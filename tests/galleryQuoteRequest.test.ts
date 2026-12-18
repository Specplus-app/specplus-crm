// "Request a Quote" gallery mode: what a quote-only request submits, how the
// shop's "Price this part" result lands on the existing line, and how quote
// rules treat these leads. Run with: npm.cmd test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  QUOTE_REQUEST_CHOICES, QUOTE_REQUEST_LEAD_TOTALS, applyPartPricing, isQuoteRequestLead, isQuoteRequestPart,
  partReferencePhotos, pricingOf, quoteRequestChoiceLabel, quoteRequestPartEntries, type QuoteRequestItem,
} from '../src/lib/galleryQuoteRequest.ts'
import { calculateQuoteTotals, leadBuildDiffersFromQuote, partNeedsPrice, partsNeedingPrice } from '../src/lib/quoteRules.ts'
import type { PartEntry } from '../src/lib/supabase.ts'

const SHOP = '11111111-2222-4333-8444-555555555555'
const REF = '0123456789abcdef0123456789abcdef'
const photo = (n: number) => `${SHOP}/${REF}/aaaaaaaa-bbbb-4ccc-8ddd-00000000000${n}.jpg`

const grille: QuoteRequestItem = {
  id: 'part-grille', name: 'Grille surround', type: 'send', notes: '  Satin black, match the trim  ',
  photo_paths: [photo(1), photo(2), photo(1)], ship_size: 'medium', lead_time_days: 5,
}
const hood: QuoteRequestItem = { id: 'part-hood', name: 'Hood', type: 'new', notes: '', photo_paths: [] }

test('customer choices use the requested wording', () => {
  assert.deepEqual(QUOTE_REQUEST_CHOICES.map((c) => c.label), ['Supply a new part', 'Paint my part'])
  assert.equal(quoteRequestChoiceLabel('new'), 'Supply a new part')
  assert.equal(quoteRequestChoiceLabel('send'), 'Paint my part')
})

test('quote-only parts are submitted unpriced, not as $0 priced parts', () => {
  const [g, h] = quoteRequestPartEntries([grille, hood])
  for (const p of [g, h]) {
    assert.equal(p.priced, false)
    assert.equal(p.price, 0)
    assert.equal(p.quote_request, true)
    assert.equal(p.group_id, undefined, 'group pricing does not apply to quoted parts')
    // partNeedsPrice flags them on a non-custom (gallery) lead.
    assert.equal(partNeedsPrice(p, false), true)
  }
  assert.deepEqual(partsNeedingPrice([g, h], false).map((p) => p.id), ['part-grille', 'part-hood'])
  assert.deepEqual(QUOTE_REQUEST_LEAD_TOTALS, { parts_total: 0, shipping_total: 0, grand_total: 0, estimated_lead_time_days: 0 })
})

test('choice, notes and example photos travel with each part', () => {
  const [g, h] = quoteRequestPartEntries([grille, hood])
  assert.equal(g.type, 'send')
  assert.equal(g.highlight_color, 'green')
  assert.equal(g.notes, 'Satin black, match the trim')
  assert.deepEqual(g.reference_image_paths, [photo(1), photo(2)], 'duplicates dropped, order kept')
  assert.equal(g.reference_image_path, photo(1), 'first photo kept where older screens read it')
  assert.equal(g.ship_size, 'medium')
  assert.equal(g.lead_time_days, 5)
  // Photos and notes are optional.
  assert.equal(h.type, 'new')
  assert.equal(h.highlight_color, 'blue')
  assert.equal(h.notes, null)
  assert.equal(h.reference_image_path, null)
  assert.deepEqual(h.reference_image_paths, [])
  assert.deepEqual(partReferencePhotos(h), [])
})

test('reference photos cover custom-build parts and quote requests', () => {
  assert.deepEqual(partReferencePhotos({ reference_image_path: photo(3) }), [photo(3)])
  assert.deepEqual(partReferencePhotos({ reference_image_path: photo(1), reference_image_paths: [photo(1), photo(2)] }), [photo(1), photo(2)])
  assert.deepEqual(partReferencePhotos({ reference_image_path: null, reference_image_paths: null }), [])
})

test('quote-request leads are recognized; custom and priced leads are not', () => {
  const parts = quoteRequestPartEntries([grille])
  assert.equal(isQuoteRequestPart(parts[0]), true)
  assert.equal(isQuoteRequestLead({ is_custom: false, selected_parts: parts }), true)
  assert.equal(isQuoteRequestLead({ is_custom: true, selected_parts: parts }), false)
  assert.equal(isQuoteRequestLead({ is_custom: false, selected_parts: [{ id: 'x', name: 'X', type: 'new', price: 200 }] }), false)
  assert.equal(isQuoteRequestLead({ is_custom: false, selected_parts: null }), false)
})

// What ShopCustomPricingModal hands back for the grille: the item plus pricing.
function priceInModal(item: PartEntry): PartEntry {
  return {
    ...item, name: item.name, type: 'send', part_cost: 0, paint_price: 185, ship_size: 'small', lead_time_days: 4,
    price: 185, highlight_color: 'green', priced: true,
  }
}

test('pricing a part updates its existing line in place and never adds one', () => {
  const lead = quoteRequestPartEntries([grille, hood])
  // The lead page opens the editor with the shape-enriched part; shapes must
  // not be written into selected_parts.
  const tapped = { ...lead[0], svg_path: 'M 1 1 L 2 2 Z', view: 'front' as const }
  const updated = applyPartPricing(lead, priceInModal(tapped))
  assert.equal(updated.length, 2)
  assert.equal(updated.filter((p) => p.id === 'part-grille').length, 1)
  const g = updated[0]
  assert.equal(g.priced, true)
  assert.equal(g.price, 185)
  assert.equal(g.paint_price, 185)
  assert.equal(g.notes, 'Satin black, match the trim')
  assert.deepEqual(g.reference_image_paths, [photo(1), photo(2)])
  assert.equal(g.quote_request, true)
  assert.equal(g.svg_path, undefined)
  assert.equal(partNeedsPrice(g, false), false)
  assert.deepEqual(updated[1], lead[1], 'other lines untouched')
  // No matching line: nothing is appended.
  const other = applyPartPricing(lead, priceInModal({ ...lead[0], id: 'missing' }))
  assert.deepEqual(other, lead)
})

test('the same pricing lands on the matching draft quote line', () => {
  // A draft quote snapshot carries the vehicle shapes; pricing keeps them.
  const draftParts = quoteRequestPartEntries([grille, hood]).map((p) => ({ ...p, svg_path: `M ${p.id}`, view: 'front' as const }))
  const priced = priceInModal(quoteRequestPartEntries([grille])[0])
  const after = applyPartPricing(draftParts, priced)
  assert.equal(after.length, 2)
  assert.equal(after[0].svg_path, 'M part-grille')
  assert.equal(after[0].price, 185)
  assert.equal(after[0].priced, true)
  const totals = calculateQuoteTotals({ selected_parts: after, custom_line_items: [], discount_amount: 0, tax_rate: 0, shipping_total: 0 })
  assert.equal(totals.parts_total, 185)
  assert.deepEqual(partsNeedingPrice(after, false).map((p) => p.id), ['part-hood'])
})

test('pricingOf only carries the editor fields', () => {
  const p = pricingOf({ id: 'x', name: 'N', type: 'new', price: 10, priced: true, notes: 'keep', reference_image_path: photo(1) })
  assert.deepEqual(Object.keys(p).sort(), ['name', 'price', 'priced', 'type'])
})

test('quote-request leads do not raise the "build changed" warning; priced gallery leads still do', () => {
  const leadParts = quoteRequestPartEntries([grille])
  const quoteParts = applyPartPricing(leadParts, priceInModal(leadParts[0]))
  assert.equal(leadBuildDiffersFromQuote({ is_custom: false, selected_parts: leadParts }, { selected_parts: quoteParts }), false)
  const priced: PartEntry[] = [{ id: 'bumper', name: 'Bumper', type: 'new', price: 650 }]
  assert.equal(leadBuildDiffersFromQuote({ is_custom: false, selected_parts: priced }, { selected_parts: [{ ...priced[0], price: 700 }] }), true)
  assert.equal(leadBuildDiffersFromQuote({ is_custom: false, selected_parts: priced }, { selected_parts: priced }), false)
})
