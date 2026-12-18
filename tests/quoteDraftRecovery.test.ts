// Run with: npm.cmd test (Node's built-in test runner, TypeScript type stripping).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  assessQuoteDraft, clearAllQuoteDrafts, clearQuoteDraft, quoteDraftKey, readQuoteDraft, writeQuoteDraft,
  type DraftStorage,
} from '../src/lib/quoteDraftRecovery.ts'

function memoryStorage(): DraftStorage & { map: Map<string, string> } {
  const map = new Map<string, string>()
  return {
    map,
    get length() { return map.size },
    key: (i: number) => Array.from(map.keys())[i] ?? null,
    getItem: (k: string) => (map.has(k) ? map.get(k)! : null),
    setItem: (k: string, v: string) => { map.set(k, String(v)) },
    removeItem: (k: string) => { map.delete(k) },
  }
}

const scope = { userId: 'user-a', shopId: 'shop-1', leadId: 'lead-1', quoteId: 'quote-1' }
const form = {
  selected_parts: [{ id: 'p1', name: 'Hood', type: 'send', price: 425, priced: true }],
  custom_line_items: [{ id: 'l1', description: 'Labor', quantity: 3, unit_price: 90 }],
  customer_notes: 'Ready in two weeks',
  internal_notes: 'Use the satin clear',
}
const quote = { id: 'quote-1', lead_id: 'lead-1', shop_id: 'shop-1', status: 'draft', updated_at: '2026-12-17T10:00:00.000Z' }
const access = { userId: 'user-a', role: 'shop_user', shopId: 'shop-1', leadId: 'lead-1' }

function saveDraft(storage: DraftStorage, extra: Partial<Parameters<typeof writeQuoteDraft>[1]> = {}) {
  return writeQuoteDraft(storage, { ...scope, baseUpdatedAt: quote.updated_at, form, partEditor: null, ...extra })
}

test('a draft round-trips prices, quantities, line items, notes and an open part editor', () => {
  const storage = memoryStorage()
  const partEditor = {
    name: 'Fender flares', type: 'new' as const, priceText: '310.5', notes: 'Primer only', activeView: 'rear' as const,
    mode: 'box' as const, area: { view: 'rear', x: 10, y: 20, w: 30, h: 15 }, outline: [],
  }
  assert.equal(saveDraft(storage, { partEditor }), true)
  const rec = readQuoteDraft<typeof form>(storage, 'user-a', 'quote-1')
  assert.ok(rec)
  assert.deepEqual(rec.form, form)
  assert.deepEqual(rec.partEditor, partEditor)
  assert.equal(rec.baseUpdatedAt, quote.updated_at)
  assert.equal(typeof rec.savedAt, 'string')
})

test('a draft is stored per user and quote and never read under another quote or account', () => {
  const storage = memoryStorage()
  saveDraft(storage)
  assert.equal(readQuoteDraft(storage, 'user-b', 'quote-1'), null)
  assert.equal(readQuoteDraft(storage, 'user-a', 'quote-2'), null)
  assert.ok(readQuoteDraft(storage, 'user-a', 'quote-1'))
})

test('a record copied under a different key is ignored', () => {
  const storage = memoryStorage()
  saveDraft(storage)
  const raw = storage.getItem(quoteDraftKey('user-a', 'quote-1'))!
  storage.setItem(quoteDraftKey('user-b', 'quote-1'), raw)
  storage.setItem(quoteDraftKey('user-a', 'quote-9'), raw)
  assert.equal(readQuoteDraft(storage, 'user-b', 'quote-1'), null)
  assert.equal(readQuoteDraft(storage, 'user-a', 'quote-9'), null)
})

test('corrupt or unknown-version records are ignored', () => {
  const storage = memoryStorage()
  storage.setItem(quoteDraftKey('user-a', 'quote-1'), '{not json')
  assert.equal(readQuoteDraft(storage, 'user-a', 'quote-1'), null)
  storage.setItem(quoteDraftKey('user-a', 'quote-1'), JSON.stringify({ ...scope, v: 99, baseUpdatedAt: 'x', form }))
  assert.equal(readQuoteDraft(storage, 'user-a', 'quote-1'), null)
})

test('unavailable or full storage does not throw', () => {
  const broken: DraftStorage = {
    length: 0, key: () => null,
    getItem: () => { throw new Error('denied') },
    setItem: () => { throw new Error('quota') },
    removeItem: () => { throw new Error('denied') },
  }
  assert.equal(saveDraft(broken), false)
  assert.equal(readQuoteDraft(broken, 'user-a', 'quote-1'), null)
  assert.doesNotThrow(() => clearQuoteDraft(broken, 'user-a', 'quote-1'))
  assert.equal(writeQuoteDraft(null, { ...scope, baseUpdatedAt: 'x', form, partEditor: null }), false)
})

test('clearing removes only that quote; sign-out clears every quote draft but nothing else', () => {
  const storage = memoryStorage()
  saveDraft(storage)
  saveDraft(storage, { quoteId: 'quote-2' })
  storage.setItem('sb-auth-token', 'keep')
  clearQuoteDraft(storage, 'user-a', 'quote-1')
  assert.equal(readQuoteDraft(storage, 'user-a', 'quote-1'), null)
  assert.ok(readQuoteDraft(storage, 'user-a', 'quote-2'))
  clearAllQuoteDrafts(storage)
  assert.equal(readQuoteDraft(storage, 'user-a', 'quote-2'), null)
  assert.equal(storage.getItem('sb-auth-token'), 'keep')
})

test('restores only when user, shop, lead and quote match and the saved quote is unchanged', () => {
  const storage = memoryStorage()
  saveDraft(storage)
  const rec = readQuoteDraft(storage, 'user-a', 'quote-1')!
  assert.equal(assessQuoteDraft(rec, quote, access), 'restore')
})

test('a draft is ignored for another user, shop, lead, quote or role', () => {
  const storage = memoryStorage()
  saveDraft(storage)
  const rec = readQuoteDraft(storage, 'user-a', 'quote-1')!
  assert.equal(assessQuoteDraft(rec, quote, { ...access, userId: 'user-b' }), 'ignore')
  // The user was moved to another shop.
  assert.equal(assessQuoteDraft(rec, quote, { ...access, shopId: 'shop-2' }), 'ignore')
  assert.equal(assessQuoteDraft(rec, quote, { ...access, shopId: null }), 'ignore')
  assert.equal(assessQuoteDraft(rec, { ...quote, shop_id: 'shop-2' }, access), 'ignore')
  assert.equal(assessQuoteDraft(rec, quote, { ...access, leadId: 'lead-2' }), 'ignore')
  assert.equal(assessQuoteDraft(rec, { ...quote, lead_id: 'lead-2' }, access), 'ignore')
  assert.equal(assessQuoteDraft(rec, { ...quote, id: 'quote-2' }, access), 'ignore')
  assert.equal(assessQuoteDraft(rec, quote, { ...access, role: 'admin' }), 'ignore')
})

test('a newer saved version or a sent quote is a conflict, never a silent restore', () => {
  const storage = memoryStorage()
  saveDraft(storage)
  const rec = readQuoteDraft(storage, 'user-a', 'quote-1')!
  assert.equal(assessQuoteDraft(rec, { ...quote, updated_at: '2026-12-17T11:30:00.000Z' }, access), 'conflict')
  assert.equal(assessQuoteDraft(rec, { ...quote, status: 'sent' }, access), 'conflict')
})
