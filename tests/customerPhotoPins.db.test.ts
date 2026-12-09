// Customer "Tap to Mark" pins end to end in the database: a custom request
// submitted with a pin (built exactly as CustomBuildFlow builds it) keeps the
// pin through the lead the shop reviews, a quote the customer opens through
// get_public_quote, and a shared build sheet, next to existing boxes and
// outlines. Runs the real migrations in an isolated in-memory PGlite database
// (tests/helpers/pgliteDb.mjs); no hosted database or network is involved.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore -- plain JS helper
import { createDb, as, one } from './helpers/pgliteDb.mjs'
import { customerUploadRef, newUploadKey } from '../src/lib/customerUploadRefs.ts'
import { customBuildPartEntries } from '../src/lib/customBuildParts.ts'
import { isPinBox, pinBox, pinNumbers } from '../src/lib/photoPins.ts'

let db: any
const ids: Record<string, string> = {}
const anon = { role: 'anon' }
const service = { role: 'service_role' }
const staff = () => ({ role: 'authenticated', id: ids.staff })
const rand = () => Math.random().toString(36).slice(2, 10)

const OUTLINE = { view: 'rear' as const, x: 30, y: 40, w: 20, h: 15, points: [{ x: 30, y: 40 }, { x: 50, y: 40 }, { x: 40, y: 55 }] }
const ITEMS = [
  { id: crypto.randomUUID(), name: 'Grille badge', type: 'send' as const, notes: 'Gloss black please', reference_image_path: null, box: pinBox('front', { x: 48.2, y: 51.7 }) },
  { id: crypto.randomUUID(), name: 'Hood', type: 'new' as const, notes: '', reference_image_path: null, box: { view: 'front' as const, x: 20, y: 10, w: 40, h: 20 } },
  { id: crypto.randomUUID(), name: 'Tailgate', type: 'send' as const, notes: '', reference_image_path: null, box: OUTLINE },
  { id: crypto.randomUUID(), name: 'Tow hook', type: 'new' as const, notes: '', reference_image_path: null, box: pinBox('rear', { x: 12, y: 88 }) },
]

before(async () => {
  db = await createDb()
  ids.shop = (await one(db, `INSERT INTO shops (name, contact_email, slug, subscription_status, trial_ends_at, is_lifetime_free)
    VALUES ('PinShop', 'pins@shops.example.test', $1, 'active', '2030-01-01T00:00:00Z', false) RETURNING id`, ['pinshop' + rand()])).id
  const u = await one(db, `INSERT INTO auth.users (email) VALUES ($1) RETURNING id`, [`staff-${rand()}@example.test`])
  await db.query(`INSERT INTO profiles (id, email, full_name, role, shop_id) VALUES ($1, $2, 'Staff', 'shop_user', $3)
    ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, shop_id = EXCLUDED.shop_id`, [u.id, `staff-${rand()}@example.test`, ids.shop])
  ids.staff = u.id
})

async function submitCustomRequest(): Promise<string> {
  // The customer's upload session and photos, as the public flow uploads them.
  const key = newUploadKey()
  const ref = await customerUploadRef(key)
  const front = `${ids.shop}/${ref}/${crypto.randomUUID()}.jpg`
  const rear = `${ids.shop}/${ref}/${crypto.randomUUID()}.jpg`
  for (const p of [front, rear]) {
    await as(db, anon, (tx: any) => tx.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('customer-uploads', $1)`, [p]))
  }
  const marker = rand()
  await as(db, anon, (tx: any) => tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name,
      fulfillment_mode, selected_parts, parts_total, shipping_total, grand_total, estimated_lead_time_days, status, is_custom, notes,
      front_image_url, rear_image_url, upload_key)
    VALUES ($1, 'Pat Customer', $2, 'custom', 'Custom Build', 'local', $3, 0, 0, 0, 0, 'new', true, $4, $5, $6, $7)`,
    [ids.shop, `${rand()}@customers.example.test`, JSON.stringify(customBuildPartEntries(ITEMS)), marker, front, rear, key]))
  return (await one(db, `SELECT id FROM leads WHERE notes = $1`, [marker])).id
}

function assertAnnotations(parts: any[], where: string) {
  const byName = new Map(parts.map((p) => [p.name, p]))
  const pin = byName.get('Grille badge')
  assert.equal(pin.box.view, 'front', where)
  assert.equal(Number(pin.box.x), 48.2, where)
  assert.equal(Number(pin.box.y), 51.7, where)
  assert.equal(isPinBox(pin.box), true, `${where}: pin is still a pin`)
  assert.equal(isPinBox(byName.get('Tow hook').box), true, `${where}: second pin is still a pin`)
  assert.equal(isPinBox(byName.get('Hood').box), false, `${where}: box is not a pin`)
  assert.deepEqual({ ...byName.get('Hood').box, points: undefined }, { view: 'front', x: 20, y: 10, w: 40, h: 20, points: undefined }, where)
  assert.equal(isPinBox(byName.get('Tailgate').box), false, `${where}: outline is not a pin`)
  assert.deepEqual(byName.get('Tailgate').box.points, OUTLINE.points, where)
  // Same numbers the customer saw: 1 on the front photo, 2 on the rear.
  const nos = pinNumbers(parts)
  assert.equal(nos.get(pin.id), 1, where)
  assert.equal(nos.get(byName.get('Tow hook').id), 2, where)
}

test('pins survive submission and show up for shop staff on the lead', async () => {
  const leadId = await submitCustomRequest()
  const lead = await as(db, staff(), (tx: any) => one(tx, `SELECT selected_parts, is_custom FROM leads WHERE id = $1`, [leadId]))
  assert.equal(lead.is_custom, true)
  assertAnnotations(lead.selected_parts, 'lead')
  assert.equal(lead.selected_parts.find((p: any) => p.name === 'Grille badge').notes, 'Gloss black please')
})

test('pins reach the customer quote page and a shared build sheet', async () => {
  const leadId = await submitCustomRequest()
  const lead = await as(db, staff(), (tx: any) => one(tx, `SELECT selected_parts, front_image_url, rear_image_url FROM leads WHERE id = $1`, [leadId]))
  // Staff price the request and send a quote from the lead's parts, as the quote builder does.
  const priced = lead.selected_parts.map((p: any) => ({ ...p, price: 125, priced: true }))
  const q = await as(db, staff(), (tx: any) => one(tx, `INSERT INTO quotes (lead_id, selected_parts, shipping_total, front_image_url, rear_image_url)
    VALUES ($1, $2, 0, $3, $4) RETURNING id, public_token`, [leadId, JSON.stringify(priced), lead.front_image_url, lead.rear_image_url]))
  await as(db, service, (tx: any) => tx.query(`SELECT public.mark_quote_sent($1, $2)`, [q.id, ids.staff]))

  // get_public_quote rebuilds parts from an allow-list of box keys; a pin needs none beyond view/x/y/w/h.
  const pub = await as(db, anon, (tx: any) => one(tx, `SELECT public.get_public_quote($1) AS q`, [q.public_token]))
  assertAnnotations(pub.q.selected_parts, 'customer quote')

  const sheet = await as(db, staff(), (tx: any) => one(tx, `INSERT INTO build_sheets (shop_id, shop_name, customer_name, customer_email, vehicle_name,
      front_image_url, rear_image_url, selected_parts, parts_total, grand_total, lead_id)
    VALUES ($1, 'PinShop', 'Pat Customer', 'pat@customers.example.test', 'Custom Build', $2, $3, $4, 500, 500, $5) RETURNING id`,
    [ids.shop, lead.front_image_url, lead.rear_image_url, JSON.stringify(priced), leadId]))
  const token = (await as(db, staff(), (tx: any) => one(tx, `SELECT public.create_build_sheet_share_link($1) AS t`, [sheet.id]))).t
  const shared = (await as(db, anon, (tx: any) => one(tx, `SELECT public.get_shared_build_sheet($1) AS s`, [token]))).s
  assertAnnotations(shared.selected_parts, 'shared build sheet')
})
