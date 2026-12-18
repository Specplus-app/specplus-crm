// "Request a Quote" gallery vehicles end to end in the database: the new
// vehicles.quote_only flag (default off, RLS-scoped like the rest of the
// vehicle), a quote-only request submitted anonymously with and without
// example photos, private photo access for the shop's staff only, and pricing
// that updates the existing quote line. Runs the real migrations in an
// isolated in-memory PGlite database (tests/helpers/pgliteDb.mjs); no hosted
// database or network is involved.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore -- plain JS helper
import { createDb, as, one } from './helpers/pgliteDb.mjs'
import { customerUploadRef, newUploadKey } from '../src/lib/customerUploadRefs.ts'
import { QUOTE_REQUEST_LEAD_TOTALS, applyPartPricing, quoteRequestPartEntries } from '../src/lib/galleryQuoteRequest.ts'
import { partsNeedingPrice } from '../src/lib/quoteRules.ts'

let db: any
const ids: Record<string, string> = {}
const anon = { role: 'anon' }
const staffA = () => ({ role: 'authenticated', id: ids.staffA })
const staffB = () => ({ role: 'authenticated', id: ids.staffB })
const rand = () => Math.random().toString(36).slice(2, 10)

async function makeShop(name: string): Promise<{ shop: string; staff: string }> {
  const shop = (await one(db, `INSERT INTO shops (name, contact_email, slug, subscription_status, trial_ends_at, is_lifetime_free)
    VALUES ($1, $2, $3, 'active', '2030-01-01T00:00:00Z', false) RETURNING id`, [name, `${rand()}@shops.example.test`, name.toLowerCase() + rand()])).id
  const u = await one(db, `INSERT INTO auth.users (email) VALUES ($1) RETURNING id`, [`staff-${rand()}@example.test`])
  await db.query(`INSERT INTO profiles (id, email, full_name, role, shop_id) VALUES ($1, $2, 'Staff', 'shop_user', $3)
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, shop_id = EXCLUDED.shop_id`, [u.id, `staff-${rand()}@example.test`, shop])
  return { shop, staff: u.id }
}

before(async () => {
  db = await createDb()
  const a = await makeShop('QuoteShop')
  const b = await makeShop('OtherShop')
  Object.assign(ids, { shopA: a.shop, staffA: a.staff, shopB: b.shop, staffB: b.staff })
  // A published gallery truck with a priced grille surround, created the way
  // existing vehicles were: no quote_only value given.
  ids.vehicle = (await one(db, `INSERT INTO vehicles (shop_id, name, status) VALUES ($1, 'Demo Truck', 'published') RETURNING id`, [ids.shopA])).id
  ids.grille = (await one(db, `INSERT INTO vehicle_parts (vehicle_id, name, view, svg_path, part_cost, paint_price, allow_send_parts, lead_time_days)
    VALUES ($1, 'Grille surround', 'front', 'M 10 10 L 20 10 L 20 20 Z', 240, 180, true, 5) RETURNING id`, [ids.vehicle])).id
})

test('existing and new vehicles default to the priced mode', async () => {
  const v = await one(db, `SELECT quote_only FROM vehicles WHERE id = $1`, [ids.vehicle])
  assert.equal(v.quote_only, false)
  const col = await one(db, `SELECT is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = 'public' AND table_name = 'vehicles' AND column_name = 'quote_only'`)
  assert.equal(col.is_nullable, 'NO')
  assert.equal(col.column_default, 'false')
})

test('only the shop\'s own staff can turn on Request a Quote, and part prices are kept', async () => {
  const other = await as(db, staffB(), (tx: any) => tx.query(`UPDATE vehicles SET quote_only = true WHERE id = $1`, [ids.vehicle]))
  assert.equal(other.affectedRows ?? 0, 0, 'another shop cannot change the vehicle')
  await assert.rejects(
    as(db, anon, (tx: any) => tx.query(`UPDATE vehicles SET quote_only = true WHERE id = $1`, [ids.vehicle])),
    /permission denied|row-level security/i,
  )
  assert.equal((await one(db, `SELECT quote_only FROM vehicles WHERE id = $1`, [ids.vehicle])).quote_only, false)

  await as(db, staffA(), (tx: any) => tx.query(`UPDATE vehicles SET quote_only = true WHERE id = $1`, [ids.vehicle]))
  assert.equal((await one(db, `SELECT quote_only FROM vehicles WHERE id = $1`, [ids.vehicle])).quote_only, true)
  const part = await one(db, `SELECT part_cost, paint_price FROM vehicle_parts WHERE id = $1`, [ids.grille])
  assert.deepEqual([Number(part.part_cost), Number(part.paint_price)], [240, 180], 'configured prices untouched')

  // Customers read the flag on the published vehicle.
  const pub = await as(db, anon, (tx: any) => one(tx, `SELECT quote_only FROM vehicles WHERE id = $1`, [ids.vehicle]))
  assert.equal(pub.quote_only, true)
})

async function submitQuoteOnly(photoCount: number): Promise<{ leadId: string; photos: string[] }> {
  const key = newUploadKey()
  const ref = await customerUploadRef(key)
  const photos = Array.from({ length: photoCount }, () => `${ids.shopA}/${ref}/${crypto.randomUUID()}.jpg`)
  for (const p of photos) {
    await as(db, anon, (tx: any) => tx.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('customer-uploads', $1)`, [p]))
  }
  const parts = quoteRequestPartEntries([
    { id: ids.grille, name: 'Grille surround', type: 'send', notes: 'Satin black', photo_paths: photos, ship_size: 'medium', lead_time_days: 5 },
  ])
  const marker = rand()
  await as(db, anon, (tx: any) => tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name,
      fulfillment_mode, selected_parts, parts_total, shipping_total, grand_total, estimated_lead_time_days, status, notes ${photoCount ? ', upload_key' : ''})
    VALUES ($1, 'Pat Customer', $2, $3, 'Demo Truck', 'local', $4, $5, $6, $7, $8, 'new', $9 ${photoCount ? ', $10' : ''})`,
    [ids.shopA, `${rand()}@customers.example.test`, ids.vehicle, JSON.stringify(parts),
      QUOTE_REQUEST_LEAD_TOTALS.parts_total, QUOTE_REQUEST_LEAD_TOTALS.shipping_total, QUOTE_REQUEST_LEAD_TOTALS.grand_total,
      QUOTE_REQUEST_LEAD_TOTALS.estimated_lead_time_days, marker, ...(photoCount ? [key] : [])]))
  const lead = await one(db, `SELECT id, upload_ref, upload_key FROM leads WHERE notes = $1`, [marker])
  if (photoCount) assert.equal(lead.upload_ref, ref, 'photos are bound to this request')
  else assert.equal(lead.upload_ref, null)
  assert.equal(lead.upload_key, null, 'the key is never stored')
  return { leadId: lead.id, photos }
}

test('a quote-only request with example photos: staff see it unpriced, with private photos for their shop only', async () => {
  const { leadId, photos } = await submitQuoteOnly(2)
  const lead = await as(db, staffA(), (tx: any) => one(tx, `SELECT is_custom, selected_parts, grand_total FROM leads WHERE id = $1`, [leadId]))
  assert.equal(lead.is_custom, false)
  assert.equal(Number(lead.grand_total), 0)
  const [part] = lead.selected_parts
  assert.equal(part.priced, false)
  assert.equal(part.quote_request, true)
  assert.equal(part.type, 'send')
  assert.equal(part.notes, 'Satin black')
  assert.deepEqual(part.reference_image_paths, photos)
  assert.equal(partsNeedingPrice(lead.selected_parts, false).length, 1)

  const sees = async (who: any) => (await as(db, who, (tx: any) => tx.query(`SELECT name FROM storage.objects WHERE name = ANY($1)`, [photos]))).rows.length
  assert.equal(await sees(staffA()), 2, 'the shop sees the example photos')
  assert.equal(await sees(staffB()), 0, 'another shop does not')
  assert.equal(await sees(anon), 0, 'customers cannot list uploads')
  const otherLead = await as(db, staffB(), (tx: any) => tx.query(`SELECT id FROM leads WHERE id = $1`, [leadId]))
  assert.equal(otherLead.rows.length, 0, 'another shop cannot see the lead')
})

test('a quote-only request without attachments submits', async () => {
  const { leadId } = await submitQuoteOnly(0)
  const lead = await as(db, staffA(), (tx: any) => one(tx, `SELECT selected_parts FROM leads WHERE id = $1`, [leadId]))
  assert.equal(lead.selected_parts[0].reference_image_path, null)
  assert.deepEqual(lead.selected_parts[0].reference_image_paths, [])
  assert.equal(lead.selected_parts[0].priced, false)
})

test('pricing the part updates its single quote line, and the customer quote exposes no notes or photos', async () => {
  const { leadId } = await submitQuoteOnly(1)
  const lead = await as(db, staffA(), (tx: any) => one(tx, `SELECT selected_parts FROM leads WHERE id = $1`, [leadId]))
  const q = await as(db, staffA(), (tx: any) => one(tx, `INSERT INTO quotes (lead_id, selected_parts, shipping_total)
    VALUES ($1, $2, 0) RETURNING id, public_token, parts_total`, [leadId, JSON.stringify(lead.selected_parts)]))
  assert.equal(Number(q.parts_total), 0)

  // "Price this part": same line, priced, on the lead and on the open draft.
  const priced = { ...lead.selected_parts[0], type: 'send', part_cost: 0, paint_price: 185, price: 185, priced: true }
  const leadParts = applyPartPricing(lead.selected_parts, priced)
  await as(db, staffA(), (tx: any) => tx.query(`UPDATE leads SET selected_parts = $2 WHERE id = $1`, [leadId, JSON.stringify(leadParts)]))
  const draft = await as(db, staffA(), (tx: any) => one(tx, `SELECT selected_parts FROM quotes WHERE id = $1 AND status = 'draft'`, [q.id]))
  await as(db, staffA(), (tx: any) => tx.query(`UPDATE quotes SET selected_parts = $2 WHERE id = $1 AND status = 'draft'`,
    [q.id, JSON.stringify(applyPartPricing(draft.selected_parts, priced))]))

  const after = await as(db, staffA(), (tx: any) => one(tx, `SELECT selected_parts, parts_total, grand_total FROM quotes WHERE id = $1`, [q.id]))
  assert.equal(after.selected_parts.length, 1, 'no duplicate line')
  assert.equal(after.selected_parts[0].priced, true)
  assert.equal(Number(after.parts_total), 185, 'totals recomputed by the database')
  assert.equal(Number(after.grand_total), 185)
  // Another shop cannot touch the quote.
  const blocked = await as(db, staffB(), (tx: any) => tx.query(`UPDATE quotes SET selected_parts = '[]'::jsonb WHERE id = $1`, [q.id]))
  assert.equal(blocked.affectedRows ?? 0, 0)

  // Once sent, the customer's quote shows the part and price, never notes or photo paths.
  await db.query(`UPDATE quotes SET status = 'sent', sent_at = now() WHERE id = $1`, [q.id])
  const pub = await as(db, anon, (tx: any) => one(tx, `SELECT public.get_public_quote($1) AS q`, [q.public_token]))
  const part = pub.q.selected_parts[0]
  assert.equal(part.name, 'Grille surround')
  assert.equal(Number(part.price), 185)
  for (const hidden of ['notes', 'reference_image_path', 'reference_image_paths', 'priced', 'quote_request', 'paint_price']) {
    assert.equal(part[hidden], undefined, `${hidden} stays internal`)
  }
})
