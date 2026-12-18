// Local recovery drafts for the shop-side quote editor.
//
// Phones often freeze or discard a backgrounded tab, so unsaved quote edits
// are copied to localStorage as they happen (not only on a background/unload
// event). A recovery draft is tied to one signed-in user, shop, lead and quote,
// and records which saved version of the quote the edits started from, so it
// is never applied to another quote or account, or silently on top of a newer
// saved version.

const KEY_PREFIX = 'specplus:quote-draft:v1:'
const VERSION = 1

// Minimal Storage surface so tests can pass an in-memory store.
export type DraftStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'key' | 'length'>

// What an open "Add Build Item" editor was holding.
export type PartEditorDraft = {
  name: string
  type: 'new' | 'send'
  priceText: string
  notes: string
  activeView: 'front' | 'rear'
  mode: 'box' | 'outline'
  area: unknown | null
  outline: { x: number; y: number }[]
}

export type QuoteDraftScope = {
  userId: string
  shopId: string
  leadId: string
  quoteId: string
}

export type QuoteDraftRecord<F = unknown> = QuoteDraftScope & {
  v: number
  // The quote's updated_at when these edits started.
  baseUpdatedAt: string
  savedAt: string
  form: F
  partEditor: PartEditorDraft | null
}

export function quoteDraftKey(userId: string, quoteId: string): string {
  return `${KEY_PREFIX}${userId}:${quoteId}`
}

export function writeQuoteDraft<F>(storage: DraftStorage | null, record: Omit<QuoteDraftRecord<F>, 'v' | 'savedAt'> & { savedAt?: string }): boolean {
  if (!storage) return false
  const full: QuoteDraftRecord<F> = { ...record, v: VERSION, savedAt: record.savedAt ?? new Date().toISOString() }
  try {
    storage.setItem(quoteDraftKey(record.userId, record.quoteId), JSON.stringify(full))
    return true
  } catch {
    // Storage full or unavailable (e.g. some private modes): editing still works.
    return false
  }
}

// Returns the recovery draft for exactly this user and quote, or null. A record
// whose stored ids don't match the key it was read under is ignored.
export function readQuoteDraft<F = unknown>(storage: DraftStorage | null, userId: string, quoteId: string): QuoteDraftRecord<F> | null {
  if (!storage || !userId || !quoteId) return null
  let raw: string | null = null
  try {
    raw = storage.getItem(quoteDraftKey(userId, quoteId))
  } catch {
    return null
  }
  if (!raw) return null
  try {
    const rec = JSON.parse(raw) as QuoteDraftRecord<F>
    if (!rec || typeof rec !== 'object' || rec.v !== VERSION) return null
    if (rec.userId !== userId || rec.quoteId !== quoteId) return null
    if (typeof rec.shopId !== 'string' || typeof rec.leadId !== 'string' || typeof rec.baseUpdatedAt !== 'string') return null
    if (!rec.form || typeof rec.form !== 'object') return null
    return { ...rec, partEditor: rec.partEditor ?? null }
  } catch {
    return null
  }
}

export function clearQuoteDraft(storage: DraftStorage | null, userId: string, quoteId: string): void {
  if (!storage || !userId || !quoteId) return
  try {
    storage.removeItem(quoteDraftKey(userId, quoteId))
  } catch {
    // Nothing to do.
  }
}

// Removes every quote recovery draft on this device (used on explicit sign-out
// so prices and internal notes don't linger on a shared device).
export function clearAllQuoteDrafts(storage: DraftStorage | null): void {
  if (!storage) return
  try {
    const keys: string[] = []
    for (let i = 0; i < storage.length; i++) {
      const k = storage.key(i)
      if (k && k.startsWith(KEY_PREFIX)) keys.push(k)
    }
    keys.forEach((k) => storage.removeItem(k))
  } catch {
    // Nothing to do.
  }
}

export type DraftQuoteState = {
  id: string
  lead_id: string
  shop_id: string
  status: string
  updated_at: string
}

export type DraftAccess = {
  userId: string
  role: string
  shopId: string | null
  leadId: string
}

// What to do with a recovery draft for the quote that was just loaded:
// - 'restore':  same user, shop, lead and quote, and the quote is still the same
//               saved draft the edits started from.
// - 'conflict': the quote was saved (or sent) since the edits started; the shop
//               must choose, nothing is applied automatically.
// - 'ignore':   the draft doesn't belong to this user/shop/lead/quote; leave it.
// `quote` must be a row the signed-in user just fetched under RLS, which is the
// server-side confirmation that they can still access it.
export function assessQuoteDraft(rec: QuoteDraftRecord, quote: DraftQuoteState, access: DraftAccess): 'restore' | 'conflict' | 'ignore' {
  if (access.role !== 'shop_user' || !access.shopId) return 'ignore'
  if (rec.userId !== access.userId) return 'ignore'
  if (rec.quoteId !== quote.id) return 'ignore'
  if (rec.shopId !== access.shopId || quote.shop_id !== access.shopId) return 'ignore'
  if (rec.leadId !== access.leadId || quote.lead_id !== access.leadId) return 'ignore'
  if (quote.status !== 'draft') return 'conflict'
  return rec.baseUpdatedAt === quote.updated_at ? 'restore' : 'conflict'
}

export function browserDraftStorage(): DraftStorage | null {
  try {
    return typeof window !== 'undefined' ? window.localStorage : null
  } catch {
    return null
  }
}
