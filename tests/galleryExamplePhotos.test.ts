// Optional notes and example photos on gallery parts, in both pricing modes:
// what "Show Prices" and "Request a Quote" vehicles submit, and that editing a
// build keeps what the customer attached. Run with: npm.cmd test
import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  QUOTE_REQUEST_LEAD_TOTALS, attachmentFieldsOf, galleryLeadBuild, isQuoteRequestLead, partReferencePhotos, pricedPartEntries,
  type PartAttachments,
} from '../src/lib/galleryQuoteRequest.ts'
import { buildSignature, calculateQuoteTotals, partsNeedingPrice } from '../src/lib/quoteRules.ts'
import type { PartEntry } from '../src/lib/supabase.ts'

const KEY = 'a'.repeat(64)
const photo = (n: number) => `11111111-2222-4333-8444-555555555555/0123456789abcdef0123456789abcdef/aaaaaaaa-bbbb-4ccc-8ddd-00000000000${n}.jpg`

// A grouped part bought new with a paint style and an option, its paint-only
// group mate, and an ungrouped part.
const bumper: PartEntry = {
  id: 'bumper', name: 'Front bumper', type: 'new', price: 1015, group_id: 'g1', group_name: 'Front end', highlight_color: 'green',
  paint_style_id: 'gloss', paint_style_name: 'Gloss', selected_options: [{ id: 'sensor', name: 'Sensor holes', price: 65 }],
  ship_size: 'large', lead_time_days: 7,
}
const grille: PartEntry = {
  id: 'grille', name: 'Grille surround', type: 'send', price: 180, group_id: 'g1', group_name: 'Front end', highlight_color: 'green',
  paint_style_id: null, paint_style_name: null, selected_options: [], ship_size: 'medium', lead_time_days: 5,
}
const hood: PartEntry = { id: 'hood', name: 'Hood', type: 'send', price: 450, highlight_color: 'green', ship_size: 'x-large', lead_time_days: 5 }
const parts = [bumper, grille, hood]
const totals = { parts_total: 1645, shipping_total: 120, grand_total: 1765, estimated_lead_time_days: 14 }
const attachments = new Map<string, PartAttachments>([
  ['bumper', { notes: '  Match the hood stripe ', photos: [photo(1), photo(2), photo(1)] }],
  ['grille', { notes: '', photos: [] }],
  ['hood', { notes: '', photos: [photo(3)] }],
])
const build = (quoteOnly: boolean, a: Map<string, PartAttachments> = attachments) =>
  galleryLeadBuild({ quoteOnly, parts, attachments: a, totals, uploadKey: KEY })

for (const quoteOnly of [false, true]) {
  const mode = quoteOnly ? 'Request a Quote' : 'Show Prices'

  test(`${mode}: notes and photos are submitted on the part they were added to`, () => {
    const { selected_parts: [b, g, h], upload_key } = build(quoteOnly)
    assert.deepEqual([b.id, g.id, h.id], ['bumper', 'grille', 'hood'])
    assert.equal(b.notes, 'Match the hood stripe')
    assert.deepEqual(b.reference_image_paths, [photo(1), photo(2)], 'duplicates dropped, order kept')
    assert.equal(b.reference_image_path, photo(1))
    assert.equal(g.notes ?? null, null)
    assert.deepEqual(partReferencePhotos(g), [])
    assert.equal(h.notes ?? null, null)
    assert.deepEqual(partReferencePhotos(h), [photo(3)])
    assert.equal(upload_key, KEY, 'the request proves it owns its photos')
  })

  test(`${mode}: the upload key is sent only when there are photos`, () => {
    assert.equal('upload_key' in build(quoteOnly, new Map()), false)
    assert.equal('upload_key' in build(quoteOnly, new Map([['hood', { notes: 'Notes only', photos: [] }]])), false)
  })

  test(`${mode}: attachments of a part that is not in the build are not submitted`, () => {
    const b = build(quoteOnly, new Map([['tailgate', { notes: 'Removed', photos: [photo(4)] }]]))
    assert.equal(b.selected_parts.length, 3)
    assert.equal(JSON.stringify(b).includes(photo(4)), false)
    assert.equal('upload_key' in b, false)
  })
}

test('Show Prices: a build without attachments is submitted exactly as configured', () => {
  assert.deepEqual(build(false, new Map()), { selected_parts: parts, ...totals })
  // Opening and saving a part without adding anything stores empty attachments.
  assert.deepEqual(pricedPartEntries(parts, new Map(parts.map((p) => [p.id, { notes: '  ', photos: [] }]))), parts)
})

test('Show Prices: attachments change no price, style, option, group or total', () => {
  const b = build(false)
  b.selected_parts.forEach((p, i) => {
    const { notes: _n, reference_image_path: _p, reference_image_paths: _ps, ...configured } = p
    assert.deepEqual(configured, parts[i])
  })
  assert.deepEqual([b.parts_total, b.shipping_total, b.grand_total, b.estimated_lead_time_days], [1645, 120, 1765, 14])
  assert.equal(buildSignature(b.selected_parts), buildSignature(parts), 'no false "build changed" warning')
  assert.equal(partsNeedingPrice(b.selected_parts, false).length, 0)
  assert.equal(isQuoteRequestLead({ is_custom: false, selected_parts: b.selected_parts }), false)
  const quote = (selected_parts: PartEntry[]) =>
    calculateQuoteTotals({ selected_parts, custom_line_items: [], discount_amount: 0, tax_rate: 8, shipping_total: 120 })
  assert.deepEqual(quote(b.selected_parts), quote(parts))
})

test('Request a Quote: parts stay unpriced and prices are never submitted', () => {
  const b = build(true)
  for (const p of b.selected_parts) {
    assert.equal(p.price, 0)
    assert.equal(p.priced, false)
    assert.equal(p.quote_request, true)
    assert.equal(p.group_id, undefined)
  }
  for (const [k, v] of Object.entries(QUOTE_REQUEST_LEAD_TOTALS)) assert.equal(b[k as keyof typeof QUOTE_REQUEST_LEAD_TOTALS], v)
})

test('re-adding a part while editing a build restores only its notes and photos', () => {
  const [b] = build(false).selected_parts
  assert.deepEqual(attachmentFieldsOf(b), {
    notes: 'Match the hood stripe', reference_image_path: photo(1), reference_image_paths: [photo(1), photo(2)],
  })
  assert.deepEqual(attachmentFieldsOf(hood), {})
  assert.deepEqual(attachmentFieldsOf(undefined), {}, 'a part the customer never submitted')
})
