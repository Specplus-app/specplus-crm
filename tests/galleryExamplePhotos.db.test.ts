// Example photos on gallery requests end to end in the database, for both
// pricing modes: anonymous submission, private photos readable by the shop's
// own staff only, no access to another request's photos, and staff edits that
// keep the attachments. Runs the real migrations in an isolated in-memory
// PGlite database (tests/helpers/pgliteDb.mjs); no hosted database or network
// is involved.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore -- plain JS helper
import { createDb, as, one } from './helpers/pgliteDb.mjs'
import { customerUploadRef, newUploadKey } from '../src/lib/customerUploadRefs.ts'
import { galleryLeadBuild, partReferencePhotos, type PartAttachments } from '../src/lib/galleryQuoteRequest.ts'
import type { PartEntry } from '../src/lib/supabase.ts'

let db: any
const ids: Record<string, string> = {}
const anon = { role: 'anon' }
const service = { role: 'service_role' }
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

async function makeVehicle(quoteOnly: boolean): Promise<{ vehicle: string; grille: string; hood: string }> {
  const vehicle = (await one(db, `INSERT INTO vehicles (shop_id, name, status, quote_only) VALUES ($1, 'Demo Truck', 'published', $2) RETURNING id`,
    [ids.shopA, quoteOnly])).id
  const part = async (name: string) => (await one(db, `INSERT INTO vehicle_parts (vehicle_id, name, view, svg_path, part_cost, paint_price, allow_send_parts, lead_time_days)
    VALUES ($1, $2, 'front', 'M 10 10 L 20 10 L 20 20 Z', 240, 180, true, 5) RETURNING id`, [vehicle, name])).id
  return { vehicle, grille: await part('Grille surround'), hood: await part('Hood') }
}

before(async () => {
  db = await createDb()
  const a = await makeShop('PhotoShop')
  const b = await makeShop('OtherShop')
  Object.assign(ids, { shopA: a.shop, staffA: a.staff, shopB: b.shop, staffB: b.staff })
})

const upload = (path: string) =>
  as(db, anon, (tx: any) => tx.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('customer-uploads', $1)`, [path]))

// Submits a grille + hood request the way the customizer does. `photos` are
// uploaded under this request's key unless `claimed` paths are given.
async function submit(quoteOnly: boolean, options: { claimed?: string[] } = {}) {
  const v = await makeVehicle(quoteOnly)
  const key = newUploadKey()
  const ref = await customerUploadRef(key)
  let photos = options.claimed
  if (!photos) {
    photos = Array.from({ length: 2 }, () => `${ids.shopA}/${ref}/${crypto.randomUUID()}.jpg`)
    for (const p of photos) await upload(p)
  }
  const parts: PartEntry[] = [
    { id: v.grille, name: 'Grille surround', type: 'new', price: 420, highlight_color: 'green', ship_size: 'medium', lead_time_days: 5 },
    { id: v.hood, name: 'Hood', type: 'send', price: 180, highlight_color: 'green', ship_size: 'medium', lead_time_days: 5 },
  ]
  const attachments = new Map<string, PartAttachments>([[v.grille, { notes: 'Satin black', photos }]])
  const build = galleryLeadBuild({
    quoteOnly, parts, attachments, uploadKey: key,
    totals: { parts_total: 600, shipping_total: 0, grand_total: 600, estimated_lead_time_days: 5 },
  })
  const marker = rand()
  await as(db, anon, (tx: any) => tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name, fulfillment_mode,
      selected_parts, parts_total, shipping_total, grand_total, estimated_lead_time_days, upload_key, status, notes)
    VALUES ($1, 'Pat Customer', $2, $3, 'Demo Truck', 'local', $4, $5, $6, $7, $8, $9, 'new', $10)`,
    [ids.shopA, `${rand()}@customers.example.test`, v.vehicle, JSON.stringify(build.selected_parts), build.parts_total, build.shipping_total,
      build.grand_total, build.estimated_lead_time_days, build.upload_key ?? null, marker]))
  const lead = await one(db, `SELECT id, upload_ref, upload_key FROM leads WHERE notes = $1`, [marker])
  return { ...v, leadId: lead.id as string, lead, ref, photos }
}

const leadParts = async (who: any, leadId: string): Promise<PartEntry[]> =>
  (await as(db, who, (tx: any) => one(tx, `SELECT selected_parts FROM leads WHERE id = $1`, [leadId]))).selected_parts
const readable = async (who: any, photos: string[]): Promise<number> =>
  (await as(db, who, (tx: any) => tx.query(`SELECT name FROM storage.objects WHERE name = ANY($1)`, [photos]))).rows.length

async function sentQuote(leadId: string): Promise<string> {
  const q = await as(db, staffA(), async (tx: any) => one(tx, `INSERT INTO quotes (lead_id, selected_parts, shipping_total)
    SELECT id, selected_parts, 0 FROM leads WHERE id = $1 RETURNING id, public_token`, [leadId]))
  await db.query(`UPDATE quotes SET status = 'sent', sent_at = now() WHERE id = $1`, [q.id])
  return q.public_token
}
const quotePhotos = async (token: string): Promise<string[]> =>
  (await as(db, service, (tx: any) => one(tx, `SELECT public.customer_photo_paths('quote', $1) AS p`, [token]))).p

for (const quoteOnly of [false, true]) {
  const mode = quoteOnly ? 'Request a Quote' : 'Show Prices'

  test(`${mode}: staff see the notes and photos on the right part; nobody else can read them`, async () => {
    const { leadId, lead, ref, photos, vehicle } = await submit(quoteOnly)
    assert.equal(lead.upload_ref, ref, 'photos are bound to this request')
    assert.equal(lead.upload_key, null, 'the key is never stored')

    const [grille, hood] = await leadParts(staffA(), leadId)
    assert.equal(grille.notes, 'Satin black')
    assert.deepEqual(partReferencePhotos(grille), photos)
    assert.deepEqual(partReferencePhotos(hood), [])
    assert.deepEqual([grille.price, hood.price], quoteOnly ? [0, 0] : [420, 180])

    assert.equal(await readable(staffA(), photos), 2)
    assert.equal(await readable(staffB(), photos), 0, 'another shop cannot read them')
    assert.equal(await readable(anon, photos), 0, 'the public cannot read them')
    const other = await as(db, staffB(), (tx: any) => tx.query(`SELECT id FROM leads WHERE id = $1`, [leadId]))
    assert.equal(other.rows.length, 0)
    const v = await one(db, `SELECT quote_only FROM vehicles WHERE id = $1`, [vehicle])
    assert.equal(v.quote_only, quoteOnly, 'the vehicle keeps its pricing mode')
  })

  test(`${mode}: a request cannot open photos that belong to another request`, async () => {
    const victim = await submit(quoteOnly)
    const attacker = await submit(quoteOnly, { claimed: victim.photos })
    assert.notEqual(attacker.lead.upload_ref, victim.ref)
    assert.deepEqual(await quotePhotos(await sentQuote(attacker.leadId)), [])
    assert.deepEqual(await quotePhotos(await sentQuote(victim.leadId)), [victim.photos[0]], 'its own request can')
  })

  test(`${mode}: the customer's quote never exposes notes or photo paths`, async () => {
    const { leadId, photos } = await submit(quoteOnly)
    const token = await sentQuote(leadId)
    const { q } = await as(db, anon, (tx: any) => one(tx, `SELECT public.get_public_quote($1) AS q`, [token]))
    assert.equal(q.selected_parts.length, 2)
    const json = JSON.stringify(q.selected_parts)
    assert.equal(json.includes('Satin black'), false)
    for (const p of photos) assert.equal(json.includes(p), false)
  })

  test(`${mode}: staff edits to the build keep the attachments and photo access`, async () => {
    const { leadId, ref, photos } = await submit(quoteOnly)
    const edited = (await leadParts(staffA(), leadId)).map((p) => ({ ...p, price: 500, priced: true }))
    await as(db, staffA(), (tx: any) => tx.query(`UPDATE leads SET selected_parts = $2, upload_ref = NULL WHERE id = $1`, [leadId, JSON.stringify(edited)]))
    const [grille] = await leadParts(staffA(), leadId)
    assert.equal(grille.price, 500)
    assert.equal(grille.notes, 'Satin black')
    assert.deepEqual(partReferencePhotos(grille), photos)
    assert.equal((await one(db, `SELECT upload_ref FROM leads WHERE id = $1`, [leadId])).upload_ref, ref, 'the binding cannot be changed')
    assert.equal(await readable(staffA(), photos), 2)
  })
}

test('uploads outside a request folder, or of other file types, are refused', async () => {
  const ref = await customerUploadRef(newUploadKey())
  const uuid = crypto.randomUUID()
  for (const path of [
    `${ids.shopA}/${ref}/${uuid}.svg`, `${ids.shopA}/${ref}/${uuid}.html`, `${ids.shopA}/not-a-ref/${uuid}.jpg`,
    `${crypto.randomUUID()}/${ref}/${uuid}.jpg`, `${ids.shopA}/${ref}/../${uuid}.jpg`,
  ]) {
    await assert.rejects(upload(path), /row-level security/i, path)
  }
})
