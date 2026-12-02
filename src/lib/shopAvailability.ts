// Shop availability for customer calendar requests: the rolling booking
// window and blocked dates (Schedule page). The database functions in
// 20261028120000_add_customer_calendar_scheduling.sql are authoritative; the
// pure helpers here only shape the UI. No runtime imports, so it is unit
// tested (the loaders take the Supabase client as a parameter).
// Existing jobs never block a date; the shop decides when it is full.
import type { SupabaseClient } from '@supabase/supabase-js'
import type { DateOnly } from './scheduleDates'

const DAY_MS = 24 * 60 * 60 * 1000
const utc = (d: DateOnly) => Date.UTC(Number(d.slice(0, 4)), Number(d.slice(5, 7)) - 1, Number(d.slice(8, 10)))
const nextDay = (d: DateOnly) => new Date(utc(d) + DAY_MS).toISOString().slice(0, 10)
const daysBetween = (from: DateOnly, to: DateOnly) => Math.round((utc(to) - utc(from)) / DAY_MS)

// Same default as schedule_booking_window_days() for shops without settings.
export const DEFAULT_BOOKING_WINDOW_DAYS = 60
export const MIN_BOOKING_WINDOW_DAYS = 7
export const MAX_BOOKING_WINDOW_DAYS = 365
export const MAX_BLOCK_RANGE_DAYS = 366

export const BOOKING_WINDOW_CHOICES: { days: number; label: string }[] = [
  { days: 14, label: '2 weeks' },
  { days: 30, label: '1 month' },
  { days: 60, label: '2 months' },
  { days: 90, label: '3 months' },
  { days: 180, label: '6 months' },
  { days: 365, label: '1 year' },
]

export function bookingWindowLabel(days: number): string {
  return BOOKING_WINDOW_CHOICES.find((c) => c.days === days)?.label ?? `${days} days`
}

// Same default as schedule_shop_timezone() for shops without a setting: the
// database's UTC date, which is how every shop behaved before timezones.
export const DEFAULT_SHOP_TIMEZONE = 'UTC'

// "Today" for customer booking is the shop's local date in this IANA zone.
export type ShopAvailability = { bookingWindowDays: number; timezone: string; blockedDates: DateOnly[] }

// Common US shop timezones first, then the current setting and any other
// zone the browser knows.
export const COMMON_TIMEZONES: { id: string; label: string }[] = [
  { id: 'America/New_York', label: 'Eastern (New York)' },
  { id: 'America/Chicago', label: 'Central (Chicago)' },
  { id: 'America/Denver', label: 'Mountain (Denver)' },
  { id: 'America/Phoenix', label: 'Arizona (Phoenix)' },
  { id: 'America/Los_Angeles', label: 'Pacific (Los Angeles)' },
  { id: 'America/Anchorage', label: 'Alaska (Anchorage)' },
  { id: 'Pacific/Honolulu', label: 'Hawaii (Honolulu)' },
  { id: 'UTC', label: 'UTC' },
]

export function timezoneLabel(id: string): string {
  return COMMON_TIMEZONES.find((z) => z.id === id)?.label ?? id.replace(/_/g, ' ')
}

export function timezoneChoices(current: string | null, all: readonly string[] = []): { id: string; label: string }[] {
  const seen = new Set(COMMON_TIMEZONES.map((z) => z.id))
  const extra: string[] = []
  for (const id of [current, ...[...all].sort()]) {
    if (id && !seen.has(id)) {
      seen.add(id)
      extra.push(id)
    }
  }
  return [...COMMON_TIMEZONES, ...extra.map((id) => ({ id, label: timezoneLabel(id) }))]
}

// The shop's local calendar date at `now` (schedule_shop_today()).
export function shopLocalDate(timezone: string, now: Date = new Date()): DateOnly {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

// The customer booking window at `now`, mirroring schedule_calendar_bounds()
// (the database is authoritative): shop-local tomorrow through shop-local
// today + the window.
export function customerBookingBounds(timezone: string, windowDays: number, now: Date = new Date()): { earliest: DateOnly; latest: DateOnly } {
  const today = utc(shopLocalDate(timezone, now))
  const at = (n: number) => new Date(today + n * DAY_MS).toISOString().slice(0, 10)
  return { earliest: at(1), latest: at(windowDays) }
}

export type BlockedRange = { start: DateOnly; end: DateOnly }

// Groups sorted, unique blocked dates into consecutive ranges for display.
export function blockedRanges(dates: readonly DateOnly[]): BlockedRange[] {
  const sorted = Array.from(new Set(dates)).sort()
  const ranges: BlockedRange[] = []
  for (const d of sorted) {
    const last = ranges[ranges.length - 1]
    if (last && nextDay(last.end) === d) last.end = d
    else ranges.push({ start: d, end: d })
  }
  return ranges
}

// Checks the Block/Unblock form before calling the database (which re-checks).
export function validateBlockRange(start: string, end: string, today: DateOnly): string | null {
  if (!start) return 'Choose a date.'
  const last = end || start
  if (last < start) return 'The end date must be on or after the start date.'
  if (daysBetween(start, last) >= MAX_BLOCK_RANGE_DAYS) return 'Choose a range of one year or less.'
  if (last < today) return 'Past dates cannot be changed.'
  return null
}

type Result<T> = { data: T | null; error: string | null }

export const SAVE_FAILED = "Couldn't save the change. Check your connection and try again."

// Runs one availability change, then refreshes. Never throws: a thrown or
// returned save error is reported, and a refresh failure after a successful
// save is reported separately (the change was saved).
export async function runAvailabilityAction(
  action: () => Promise<{ error: string | null }>,
  refresh: () => Promise<void> | void,
): Promise<{ ok: boolean; error: string | null }> {
  let ok = false
  let error: string | null = null
  try {
    const result = await action()
    ok = !result.error
    error = result.error
  } catch (err) {
    error = err instanceof Error && err.message ? `${SAVE_FAILED} (${err.message})` : SAVE_FAILED
  }
  try {
    await refresh()
  } catch {
    if (ok) error = 'Saved, but the calendar could not refresh. Use the refresh button to update it.'
  }
  return { ok, error }
}

// The shop's window and its blocked dates from `from` on. Staff-only: RLS
// limits both tables to the signed-in user's shop (admins: any shop).
export async function loadShopAvailability(client: SupabaseClient, shopId: string, from: DateOnly): Promise<Result<ShopAvailability>> {
  try {
    const [settingsRes, blockedRes] = await Promise.all([
      client.from('shop_schedule_settings').select('booking_window_days, timezone').eq('shop_id', shopId).maybeSingle(),
      client.from('shop_blocked_dates').select('blocked_date').eq('shop_id', shopId).gte('blocked_date', from)
        .order('blocked_date', { ascending: true }).limit(1000),
    ])
    if (settingsRes.error || blockedRes.error) return { data: null, error: (settingsRes.error ?? blockedRes.error)!.message }
    const settings = settingsRes.data as { booking_window_days?: number; timezone?: string | null } | null
    const days = Number(settings?.booking_window_days)
    return {
      data: {
        bookingWindowDays: Number.isFinite(days) && days > 0 ? days : DEFAULT_BOOKING_WINDOW_DAYS,
        timezone: settings?.timezone || DEFAULT_SHOP_TIMEZONE,
        blockedDates: ((blockedRes.data ?? []) as { blocked_date: DateOnly }[]).map((r) => r.blocked_date),
      },
      error: null,
    }
  } catch (err) {
    return { data: null, error: err instanceof Error ? err.message : 'Network error' }
  }
}

export async function setBookingWindow(client: SupabaseClient, shopId: string, days: number): Promise<Result<{ booking_window_days: number }>> {
  const { data, error } = await client.rpc('set_schedule_booking_window', { p_shop_id: shopId, p_days: days })
  if (error) return { data: null, error: error.message }
  return { data: data as { booking_window_days: number }, error: null }
}

export async function setShopTimezone(client: SupabaseClient, shopId: string, timezone: string): Promise<Result<{ timezone: string }>> {
  const { data, error } = await client.rpc('set_schedule_timezone', { p_shop_id: shopId, p_timezone: timezone })
  if (error) return { data: null, error: error.message }
  return { data: data as { timezone: string }, error: null }
}

export async function setDatesBlocked(client: SupabaseClient, shopId: string, start: DateOnly, end: DateOnly, blocked: boolean): Promise<Result<{ changed: number }>> {
  const { data, error } = await client.rpc('set_schedule_dates_blocked', { p_shop_id: shopId, p_start: start, p_end: end, p_blocked: blocked })
  if (error) return { data: null, error: error.message }
  return { data: data as { changed: number }, error: null }
}
