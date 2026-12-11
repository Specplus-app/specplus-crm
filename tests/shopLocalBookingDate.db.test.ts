// Shop-local customer booking date cutoff
// (20261201120000_shop_local_booking_date.sql), run against the real
// migrations in an isolated in-memory PGlite database. The window helpers take
// an explicit instant, so evening/midnight/DST cases are deterministic.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore -- plain JS helper
import { createDb, applyMigrations, as, one } from './helpers/pgliteDb.mjs'
import { customerBookingBounds } from '../src/lib/shopAvailability.ts'

const MIGRATION = '20261201120000_shop_local_booking_date.sql'

let db: any
const ids: Record<string, string> = {}
const anon = { role: 'anon' }
const service = { role: 'service_role' }
// Admins here use an MFA-verified (aal2) session, as the app requires; the
// password-only admin case is covered in adminMfa.db.test.ts.
const staff = (key: string) => ({ role: 'authenticated', id: ids[key], aal: key === 'admin' ? 'aal2' : 'aal1' })
const dateText = (v: unknown) => (v instanceof Date ? v.toISOString().slice(0, 10) : v == null ? null : String(v))

before(async () => {
  db = await createDb()
  const shop = async (name: string, status: string) =>
    (await one(db, `INSERT INTO shops (name, contact_email, slug, subscription_status, trial_ends_at, is_lifetime_free)
      VALUES ($1, $2, $3, $4, '2020-01-01T00:00:00Z', false) RETURNING id`, [name, `${name}@example.test`, name.toLowerCase(), status])).id
  ids.sc = await shop('TzShopSC', 'active')
  ids.utc = await shop('TzShopUTC', 'active')
  ids.far = await shop('TzShopFar', 'active')
  ids.ro = await shop('TzShopRO', 'trial') // expired trial: read-only
  const user = async (key: string, role: string, shopId: string | null) => {
    const u = await one(db, `INSERT INTO auth.users (email) VALUES ($1) RETURNING id`, [`${key}@example.test`])
    await db.query(`INSERT INTO profiles (id, email, full_name, role, shop_id) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, shop_id = EXCLUDED.shop_id`, [u.id, `${key}@example.test`, key, role, shopId])
    ids[key] = u.id
  }
  await user('scUser', 'shop_user', ids.sc)
  await user('utcUser', 'shop_user', ids.utc)
  await user('farUser', 'shop_user', ids.far)
  await user('roUser', 'shop_user', ids.ro)
  await user('admin', 'admin', null)
})

const setTimezone = (shopId: string, tz: string | null, who: any) =>
  as(db, who, async (tx: any) => one(tx, `SELECT public.set_schedule_timezone($1, $2) AS r`, [shopId, tz])).then((r: any) => r.r)
const setWindow = (shopId: string, days: number, who: any) =>
  as(db, who, async (tx: any) => one(tx, `SELECT public.set_schedule_booking_window($1, $2) AS r`, [shopId, days]))

async function boundsAt(shopId: string, at: string) {
  const r = await one(db, `SELECT earliest, latest, public.schedule_shop_today($1, $2::timestamptz) AS today
    FROM public.schedule_calendar_bounds($1, $2::timestamptz)`, [shopId, at])
  return { today: dateText(r.today), earliest: dateText(r.earliest), latest: dateText(r.latest) }
}
const problemAt = async (shopId: string, date: string, at: string) =>
  (await one(db, `SELECT public.schedule_calendar_date_problem($1, $2::date, $3::timestamptz) AS p`, [shopId, date, at])).p

// ---------------------------------------------------------------------------
// The cutoff itself (explicit instants)
// ---------------------------------------------------------------------------

test('South Carolina evening: UTC is already tomorrow, the shop is still on today', async () => {
  assert.equal((await setTimezone(ids.sc, 'America/New_York', staff('scUser'))).ok, true)
  await setWindow(ids.sc, 60, staff('scUser'))

  // Tue Dec 1, 2026, 9:30 pm EST = Wed Dec 2, 02:30 UTC.
  const at = '2026-12-02T02:30:00Z'
  assert.deepEqual(await boundsAt(ids.sc, at), { today: '2026-12-01', earliest: '2026-12-02', latest: '2027-01-30' })
  assert.equal(await problemAt(ids.sc, '2026-12-02', at), null, 'tomorrow in Charleston is bookable')
  assert.equal(await problemAt(ids.sc, '2026-12-01', at), 'date_passed')
  assert.equal(await problemAt(ids.sc, '2027-01-30', at), null, 'last day of the window')
  assert.equal(await problemAt(ids.sc, '2027-01-31', at), 'outside_window')

  // The same instant for a shop still on the UTC default (previous behavior).
  assert.deepEqual(await boundsAt(ids.utc, at), { today: '2026-12-02', earliest: '2026-12-03', latest: '2027-01-31' })
  assert.equal(await problemAt(ids.utc, '2026-12-02', at), 'date_passed')

  // The staff-side preview computes the same window.
  assert.deepEqual(customerBookingBounds('America/New_York', 60, new Date(at)), { earliest: '2026-12-02', latest: '2027-01-30' })
  assert.deepEqual(customerBookingBounds('UTC', 60, new Date(at)), { earliest: '2026-12-03', latest: '2027-01-31' })
})

test("the shop's local midnight moves the window, not UTC midnight", async () => {
  // EST midnight Dec 2 = 05:00 UTC.
  const before = '2026-12-02T04:59:59Z'
  const after = '2026-12-02T05:00:00Z'
  assert.deepEqual(await boundsAt(ids.sc, before), { today: '2026-12-01', earliest: '2026-12-02', latest: '2027-01-30' })
  assert.deepEqual(await boundsAt(ids.sc, after), { today: '2026-12-02', earliest: '2026-12-03', latest: '2027-01-31' })
  assert.equal(await problemAt(ids.sc, '2026-12-02', before), null)
  assert.equal(await problemAt(ids.sc, '2026-12-02', after), 'date_passed')
  assert.equal(await problemAt(ids.sc, '2027-01-31', before), 'outside_window')
  assert.equal(await problemAt(ids.sc, '2027-01-31', after), null)

  // UTC midnight (7 pm in Charleston) changes nothing for the shop.
  assert.equal((await boundsAt(ids.sc, '2026-12-01T23:59:59Z')).today, '2026-12-01')
  assert.equal((await boundsAt(ids.sc, '2026-12-02T00:00:00Z')).today, '2026-12-01')

  for (const at of [before, after]) {
    const db = await boundsAt(ids.sc, at)
    assert.deepEqual(customerBookingBounds('America/New_York', 60, new Date(at)), { earliest: db.earliest, latest: db.latest })
  }
})

test('daylight-saving transitions use the offset in effect at that instant', async () => {
  // Spring forward (Mar 14, 2027): midnight Mar 15 is EDT = 04:00 UTC, an
  // hour earlier than the EST midnight a fixed -05:00 offset would assume.
  assert.equal((await boundsAt(ids.sc, '2027-03-15T03:59:59Z')).today, '2027-03-14')
  assert.equal((await boundsAt(ids.sc, '2027-03-15T04:00:00Z')).today, '2027-03-15')
  assert.equal(await problemAt(ids.sc, '2027-03-15', '2027-03-15T04:30:00Z'), 'date_passed')
  assert.equal(await problemAt(ids.sc, '2027-03-16', '2027-03-15T04:30:00Z'), null)
  // The transition night itself: 1:59 am EST then 3:00 am EDT, same date.
  assert.equal((await boundsAt(ids.sc, '2027-03-14T06:59:59Z')).today, '2027-03-14')
  assert.equal((await boundsAt(ids.sc, '2027-03-14T07:00:00Z')).today, '2027-03-14')

  // Fall back (Nov 1, 2026): midnight Nov 2 is EST = 05:00 UTC again.
  assert.equal((await boundsAt(ids.sc, '2026-11-02T04:30:00Z')).today, '2026-11-01')
  assert.equal((await boundsAt(ids.sc, '2026-11-02T05:00:00Z')).today, '2026-11-02')

  for (const at of ['2027-03-15T03:59:59Z', '2027-03-15T04:00:00Z', '2026-11-02T04:30:00Z', '2026-11-02T05:00:00Z']) {
    const db = await boundsAt(ids.sc, at)
    assert.deepEqual(customerBookingBounds('America/New_York', 60, new Date(at)), { earliest: db.earliest, latest: db.latest }, at)
  }
})

// ---------------------------------------------------------------------------
// Customer calendar and server validation agree (live now())
// ---------------------------------------------------------------------------

async function approvedLead(shopKey: 'far' | 'utc', userKey: string) {
  const email = `${Math.random().toString(36).slice(2)}@example.test`
  await as(db, anon, async (tx: any) => tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name,
      fulfillment_mode, selected_parts, parts_total, shipping_total, grand_total, estimated_lead_time_days, status, is_custom)
    VALUES ($1, 'Customer', $2, 'veh', 'Truck', 'local', '[]', 650, 0, 650, 5, 'new', true)`, [ids[shopKey], email]))
  const leadId = (await one(db, `SELECT id FROM leads WHERE customer_email = $1`, [email])).id
  const q = await as(db, staff(userKey), async (tx: any) => one(tx, `INSERT INTO quotes (lead_id, selected_parts, shipping_total)
    VALUES ($1, $2, 0) RETURNING *`, [leadId, JSON.stringify([{ id: 'p', name: 'Work', type: 'send', price: 900, priced: true }])]))
  await as(db, service, async (tx: any) => tx.query(`SELECT public.mark_quote_sent($1, $2)`, [q.id, ids[userKey]]))
  const approved = await as(db, anon, async (tx: any) => one(tx, `SELECT public.respond_to_quote($1, 'approve') AS r`, [q.public_token]))
  assert.equal(approved.r.ok, true)
  return q.public_token as string
}
const publicCalendar = (token: string) =>
  as(db, anon, async (tx: any) => one(tx, `SELECT public.get_public_schedule($1) AS s`, [token])).then((r: any) => r.s.calendar)
const book = (token: string, date: string) =>
  as(db, anon, async (tx: any) => one(tx, `SELECT public.book_schedule_date($1, $2::date) AS r`, [token, date])).then((r: any) => r.r)
const requestCalendar = (token: string, date: string) =>
  as(db, anon, async (tx: any) => one(tx, `SELECT public.request_schedule_calendar_date($1, $2::date) AS r`, [token, date])).then((r: any) => r.r)
const shift = (d: string, n: number) => new Date(Date.parse(`${d}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10)

test('the customer calendar shows exactly the dates the server accepts', async () => {
  // UTC+14: the shop's date differs from the UTC date for most of the day.
  assert.equal((await setTimezone(ids.far, 'Pacific/Kiritimati', staff('farUser'))).ok, true)
  await setWindow(ids.far, 14, staff('farUser'))
  const token = await approvedLead('far', 'farUser')

  const cal = await publicCalendar(token)
  const shopBounds = await one(db, `SELECT earliest, latest FROM public.schedule_calendar_bounds($1, now())`, [ids.far])
  assert.equal(cal.earliest, dateText(shopBounds.earliest))
  assert.equal(cal.latest, dateText(shopBounds.latest))
  assert.deepEqual(customerBookingBounds('Pacific/Kiritimati', 14), { earliest: cal.earliest, latest: cal.latest })

  assert.equal((await requestCalendar(token, shift(cal.earliest, -1))).error, 'date_passed')
  assert.equal((await book(token, shift(cal.earliest, -1))).error, 'date_passed')
  assert.equal((await book(token, shift(cal.latest, 1))).error, 'outside_window')
  const booked = await book(token, cal.earliest)
  assert.equal(booked.ok, true, JSON.stringify(booked))
  assert.equal(booked.start_date, cal.earliest, 'the booked date is stored as the same date-only value')
})

test('shops without a timezone keep the previous UTC current_date behavior', async () => {
  // No settings row at all.
  const none = await one(db, `SELECT earliest = current_date + 1 AS e, latest = current_date + 60 AS l,
    public.schedule_shop_timezone($1) AS tz FROM public.schedule_calendar_bounds($1, now())`, [ids.utc])
  assert.deepEqual(none, { e: true, l: true, tz: 'UTC' })

  const token = await approvedLead('utc', 'utcUser')
  const cal = await publicCalendar(token)
  const expected = await one(db, `SELECT (current_date + 1)::text AS e, (current_date + 60)::text AS l`)
  assert.deepEqual([cal.earliest, cal.latest], [expected.e, expected.l])
})

test('existing settings rows default to UTC and keep their window', async () => {
  const pre = await createDb({ before: MIGRATION })
  const shopId = (await one(pre, `INSERT INTO shops (name, contact_email, slug, subscription_status, is_lifetime_free)
    VALUES ('Legacy', 'legacy@example.test', 'legacy', 'active', true) RETURNING id`)).id
  await pre.query(`INSERT INTO shop_schedule_settings (shop_id, booking_window_days) VALUES ($1, 30)`, [shopId])
  await applyMigrations(pre, { from: MIGRATION })
  const row = await one(pre, `SELECT booking_window_days, timezone FROM shop_schedule_settings WHERE shop_id = $1`, [shopId])
  assert.deepEqual(row, { booking_window_days: 30, timezone: 'UTC' })
  const b = await one(pre, `SELECT earliest = current_date + 1 AS e, latest = current_date + 30 AS l FROM public.schedule_calendar_bounds($1, now())`, [shopId])
  assert.deepEqual(b, { e: true, l: true })
})

// ---------------------------------------------------------------------------
// Staff setting
// ---------------------------------------------------------------------------

test('staff set their own shop timezone; invalid names and other shops are refused', async () => {
  await setWindow(ids.utc, 30, staff('utcUser'))
  assert.deepEqual(await setTimezone(ids.utc, 'America/Chicago', staff('utcUser')), { ok: true, timezone: 'America/Chicago' })
  assert.deepEqual(await one(db, `SELECT booking_window_days, timezone FROM shop_schedule_settings WHERE shop_id = $1`, [ids.utc]),
    { booking_window_days: 30, timezone: 'America/Chicago' }, 'the window is kept')
  assert.equal((await setTimezone(ids.utc, 'UTC', staff('admin'))).ok, true, 'admins may set any shop')

  for (const bad of ['Not/AZone', '', null, '+05:00', 'America/New_York; DROP TABLE shops']) {
    await assert.rejects(setTimezone(ids.utc, bad, staff('utcUser')), /valid time zone/, String(bad))
  }
  await assert.rejects(setTimezone(ids.sc, 'UTC', staff('utcUser')), /Shop not found/)
  await assert.rejects(setTimezone(ids.ro, 'America/New_York', staff('roUser')), /read-only/)
  await assert.rejects(setTimezone(ids.utc, 'UTC', anon), /permission denied/)
  await assert.rejects(as(db, staff('utcUser'), async (tx: any) =>
    tx.query(`UPDATE shop_schedule_settings SET timezone = 'Asia/Tokyo' WHERE shop_id = $1`, [ids.utc])), /permission denied/)
  assert.equal((await one(db, `SELECT timezone FROM shop_schedule_settings WHERE shop_id = $1`, [ids.utc])).timezone, 'UTC')
})

test('the new helpers are not callable by clients', async () => {
  for (const sql of [
    `SELECT public.schedule_shop_today('${ids.sc}', now())`,
    `SELECT * FROM public.schedule_calendar_bounds('${ids.sc}', now())`,
    `SELECT public.schedule_calendar_date_problem('${ids.sc}', current_date, now())`,
    `SELECT public.schedule_shop_timezone('${ids.sc}')`,
    `SELECT public.schedule_timezone_is_valid('UTC')`,
  ]) {
    for (const who of [anon, staff('scUser')]) {
      await assert.rejects(as(db, who, async (tx: any) => tx.query(sql)), /permission denied/, sql)
    }
  }
})
