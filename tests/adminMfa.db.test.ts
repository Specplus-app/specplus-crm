// Admin MFA in the database (20261208120000_require_admin_mfa.sql): a platform
// admin signed in with only a password (aal1) gets no admin data or actions; an
// admin whose session passed the authenticator code (aal2) keeps full access;
// shop staff and anonymous customer links are unchanged. Runs the real
// migrations in an isolated in-memory PGlite database with synthetic data (see
// tests/helpers/pgliteDb.mjs). No hosted database or network access is involved.
import { test, before } from 'node:test'
import assert from 'node:assert/strict'
// @ts-ignore -- plain JS helper
import { createDb, as, one } from './helpers/pgliteDb.mjs'

let db: any
const ids: Record<string, string> = {}

const anon = { role: 'anon' }
const service = { role: 'service_role' }
const adminPasswordOnly = () => ({ role: 'authenticated', id: ids.admin, aal: 'aal1' })
const adminVerified = () => ({ role: 'authenticated', id: ids.admin, aal: 'aal2' })
const shopStaff = () => ({ role: 'authenticated', id: ids.a1, aal: 'aal1' })

const MFA_ERROR = /Admin access requires a verified authenticator code/

before(async () => {
  db = await createDb()
  const shop = async (name: string) =>
    (await one(db, `INSERT INTO shops (name, contact_email, slug, subscription_status, subscription_tier, trial_ends_at, is_lifetime_free)
      VALUES ($1, $2, $3, 'active', 'basic', '2030-01-01T00:00:00Z', false) RETURNING id`,
      [name, `${name.toLowerCase()}@shops.example.test`, name.toLowerCase()])).id
  ids.shopA = await shop('ShopA')
  ids.shopB = await shop('ShopB')
  ids.templateShop = await shop('TemplateShop')
  const user = async (key: string, role: string, shopId: string | null) => {
    const u = await one(db, `INSERT INTO auth.users (email) VALUES ($1) RETURNING id`, [`${key}@example.test`])
    await db.query(`INSERT INTO profiles (id, email, full_name, role, shop_id) VALUES ($1, $2, $3, $4, $5)
      ON CONFLICT (id) DO UPDATE SET role = EXCLUDED.role, shop_id = EXCLUDED.shop_id`, [u.id, `${key}@example.test`, key, role, shopId])
    ids[key] = u.id
  }
  await user('admin', 'admin', null)
  await user('a1', 'shop_user', ids.shopA)
  await user('b1', 'shop_user', ids.shopB)

  // A customer request on shop A, quoted and sent by shop staff.
  await as(db, anon, (tx: any) => tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name,
      fulfillment_mode, selected_parts, parts_total, shipping_total, grand_total, estimated_lead_time_days, status, is_custom, notes)
    VALUES ($1, 'Jordan Customer', 'jordan@customers.example.test', 'veh', 'Bronco', 'local', $2, 650, 0, 650, 5, 'new', false, 'mfa-lead')`,
    [ids.shopA, JSON.stringify([{ id: 'p', name: 'Bumper', type: 'new', price: 650 }])]))
  ids.lead = (await one(db, `SELECT id FROM leads WHERE notes = 'mfa-lead'`)).id
  const quote = await as(db, shopStaff(), (tx: any) => one(tx, `INSERT INTO quotes (lead_id, selected_parts, shipping_total)
    VALUES ($1, $2, 0) RETURNING id, public_token`, [ids.lead, JSON.stringify([{ id: 'p', name: 'Work', type: 'send', price: 500, priced: true }])]))
  await as(db, service, (tx: any) => tx.query(`SELECT public.mark_quote_sent($1, $2)`, [quote.id, ids.a1]))
  ids.quote = quote.id
  ids.quoteToken = quote.public_token

  // A draft (admin-only) vehicle template to push, and a customer upload in
  // shop A's folder.
  ids.template = (await one(db, `INSERT INTO vehicles (shop_id, name, year, make, model, status, front_image_path, rear_image_path, is_template)
    VALUES ($1, 'Synthetic Truck', 2024, 'Make', 'Model', 'draft', 'front.png', 'rear.png', true) RETURNING id`, [ids.templateShop])).id
  await db.query(`INSERT INTO storage.objects (bucket_id, name) VALUES ('customer-uploads', $1)`, [`${ids.shopA}/photo.jpg`])
})

const count = (who: any, sql: string, params: unknown[] = []) =>
  as(db, who, async (tx: any) => (await one(tx, `SELECT count(*)::int AS n FROM (${sql}) s`, params)).n)

// ---------------------------------------------------------------------------
// Admin signed in with only a password (aal1)
// ---------------------------------------------------------------------------

test('a password-only admin is not treated as an admin by get_current_role()', async () => {
  const r = await as(db, adminPasswordOnly(), (tx: any) => one(tx, `SELECT public.get_current_role() AS role`))
  assert.equal(r.role, 'admin_mfa_required')
})

test('a password-only admin can read only their own profile, so the app can ask for the code', async () => {
  const own = await as(db, adminPasswordOnly(), (tx: any) => tx.query(`SELECT id, role FROM profiles`))
  assert.deepEqual(own.rows, [{ id: ids.admin, role: 'admin' }])
})

test('a password-only admin reads no shops, leads, quotes, messages or customer uploads', async () => {
  const who = adminPasswordOnly()
  assert.equal(await count(who, `SELECT 1 FROM shops`), 0)
  assert.equal(await count(who, `SELECT 1 FROM leads`), 0)
  assert.equal(await count(who, `SELECT 1 FROM quotes`), 0)
  assert.equal(await count(who, `SELECT 1 FROM quote_messages`), 0)
  assert.equal(await count(who, `SELECT 1 FROM lead_events`), 0)
  assert.equal(await count(who, `SELECT 1 FROM vehicles WHERE is_template`), 0)
  assert.equal(await count(who, `SELECT 1 FROM storage.objects WHERE bucket_id = 'customer-uploads'`), 0)
})

test('a password-only admin cannot change shops, roles or subscriptions', async () => {
  const who = adminPasswordOnly()
  const shops = await as(db, who, (tx: any) => tx.query(`UPDATE shops SET subscription_status = 'cancelled', name = 'Hacked' WHERE id = $1`, [ids.shopA]))
  assert.equal(shops.affectedRows, 0)
  const promote = await as(db, who, (tx: any) => tx.query(`UPDATE profiles SET role = 'admin' WHERE id = $1`, [ids.a1]))
  assert.equal(promote.affectedRows, 0)
  const del = await as(db, who, (tx: any) => tx.query(`DELETE FROM leads WHERE id = $1`, [ids.lead]))
  assert.equal(del.affectedRows, 0)
  const after = await one(db, `SELECT s.name, s.subscription_status, p.role FROM shops s, profiles p WHERE s.id = $1 AND p.id = $2`, [ids.shopA, ids.a1])
  assert.deepEqual(after, { name: 'ShopA', subscription_status: 'active', role: 'shop_user' })
  assert.equal((await one(db, `SELECT count(*)::int AS n FROM leads WHERE id = $1`, [ids.lead])).n, 1)
})

test('a password-only admin cannot run admin database functions', async () => {
  const who = adminPasswordOnly()
  await assert.rejects(as(db, who, (tx: any) => tx.query(`SELECT public.clone_vehicle_template($1, $2::uuid[])`, [ids.template, [ids.shopB]])), MFA_ERROR)
  await assert.rejects(as(db, who, (tx: any) => tx.query(`SELECT public.send_shop_quote_message($1, 'Hello from admin')`, [ids.quote])), MFA_ERROR)
  await assert.rejects(as(db, who, (tx: any) => tx.query(`SELECT public.send_quote_follow_up($1, 'Checking in', NULL)`, [ids.quote])), MFA_ERROR)
  await assert.rejects(as(db, who, (tx: any) => tx.query(`SELECT public.set_schedule_timezone($1, 'America/Denver')`, [ids.shopA])), MFA_ERROR)
  await assert.rejects(as(db, who, (tx: any) => tx.query(`SELECT public.lead_legacy_photos($1)`, [ids.lead])))
  assert.equal((await one(db, `SELECT count(*)::int AS n FROM vehicles WHERE template_source_id = $1`, [ids.template])).n, 0)
  assert.equal((await one(db, `SELECT count(*)::int AS n FROM quote_messages WHERE sender_type = 'admin'`)).n, 0)
})

test('the MFA helpers cannot be called directly by API callers', async () => {
  for (const fn of ['public.admin_mfa_satisfied(uuid)', 'public.assert_admin_mfa(uuid)']) {
    for (const role of ['anon', 'authenticated']) {
      const r = await one(db, `SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, fn])
      assert.equal(r.ok, false, `${role} can execute ${fn}`)
    }
  }
})

test('an aal2 session of a different user does not satisfy an admin check', async () => {
  // A shop user's verified session is still a shop user.
  const r = await as(db, { role: 'authenticated', id: ids.a1, aal: 'aal2' }, (tx: any) => one(tx, `SELECT public.get_current_role() AS role`))
  assert.equal(r.role, 'shop_user')
  assert.equal(await count({ role: 'authenticated', id: ids.a1, aal: 'aal2' }, `SELECT 1 FROM shops`), 1)
})

// ---------------------------------------------------------------------------
// Admin whose session passed the authenticator code (aal2)
// ---------------------------------------------------------------------------

test('a verified admin keeps full admin read access', async () => {
  const who = adminVerified()
  const r = await as(db, who, (tx: any) => one(tx, `SELECT public.get_current_role() AS role`))
  assert.equal(r.role, 'admin')
  assert.equal(await count(who, `SELECT 1 FROM profiles`), 3)
  assert.equal(await count(who, `SELECT 1 FROM shops`), 3)
  assert.equal(await count(who, `SELECT 1 FROM leads`), 1)
  assert.equal(await count(who, `SELECT 1 FROM quotes`), 1)
  assert.equal(await count(who, `SELECT 1 FROM storage.objects WHERE bucket_id = 'customer-uploads'`), 1)
})

test('a verified admin keeps admin actions', async () => {
  const who = adminVerified()
  const { r } = await as(db, who, (tx: any) => one(tx, `SELECT public.clone_vehicle_template($1, $2::uuid[]) AS r`, [ids.template, [ids.shopB]]))
  assert.equal(r.created.length, 1)
  const msg = await as(db, who, (tx: any) => one(tx, `SELECT public.send_shop_quote_message($1, 'Hello from admin') AS r`, [ids.quote]))
  assert.equal(msg.r.ok, true)
  await as(db, who, (tx: any) => tx.query(`SELECT public.set_schedule_timezone($1, 'America/Denver')`, [ids.shopB]))
  const upd = await as(db, who, (tx: any) => tx.query(`UPDATE shops SET subscription_status = 'cancelled' WHERE id = $1`, [ids.shopB]))
  assert.equal(upd.affectedRows, 1)
  assert.equal((await one(db, `SELECT subscription_status FROM shops WHERE id = $1`, [ids.shopB])).subscription_status, 'cancelled')
  await db.query(`UPDATE shops SET subscription_status = 'active' WHERE id = $1`, [ids.shopB])
})

test('server-side (service_role) calls on behalf of an admin still work; the Edge Function checks the code', async () => {
  const lead2 = await as(db, anon, async (tx: any) => {
    await tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name, fulfillment_mode, selected_parts,
        parts_total, shipping_total, grand_total, estimated_lead_time_days, status, is_custom, notes)
      VALUES ($1, 'Sam', 'sam@customers.example.test', 'veh', 'Truck', 'local', '[]', 0, 0, 0, 1, 'new', false, 'mfa-lead-2')`, [ids.shopB])
  }).then(() => one(db, `SELECT id FROM leads WHERE notes = 'mfa-lead-2'`))
  const q = await as(db, adminVerified(), (tx: any) => one(tx, `INSERT INTO quotes (lead_id, selected_parts, shipping_total) VALUES ($1, $2, 0) RETURNING id`,
    [lead2.id, JSON.stringify([{ id: 'p', name: 'Work', type: 'send', price: 100, priced: true }])]))
  const sent = await as(db, service, (tx: any) => one(tx, `SELECT public.mark_quote_sent($1, $2) AS r`, [q.id, ids.admin]))
  assert.equal(sent.r.status, 'sent')
})

// ---------------------------------------------------------------------------
// Shop staff and customers: unchanged
// ---------------------------------------------------------------------------

test('shop staff with an ordinary password session keep their own shop access', async () => {
  const who = shopStaff()
  const r = await as(db, who, (tx: any) => one(tx, `SELECT public.get_current_role() AS role`))
  assert.equal(r.role, 'shop_user')
  assert.equal(await count(who, `SELECT 1 FROM shops`), 1)
  assert.equal(await count(who, `SELECT 1 FROM leads`), 1)
  assert.equal(await count(who, `SELECT 1 FROM quotes`), 1)
  assert.equal(await count(who, `SELECT 1 FROM storage.objects WHERE bucket_id = 'customer-uploads'`), 1)
  const msg = await as(db, who, (tx: any) => one(tx, `SELECT public.send_shop_quote_message($1, 'Hi Jordan') AS r`, [ids.quote]))
  assert.equal(msg.r.ok, true)
  await as(db, who, (tx: any) => tx.query(`SELECT public.set_schedule_timezone($1, 'America/Chicago')`, [ids.shopA]))
  const settings = await as(db, who, (tx: any) => tx.query(`UPDATE shops SET phone = '555-0100' WHERE id = $1`, [ids.shopA]))
  assert.equal(settings.affectedRows, 1)
  // Still isolated from other shops and from admin-only changes.
  assert.equal(await count(who, `SELECT 1 FROM leads WHERE shop_id = $1`, [ids.shopB]), 0)
  await assert.rejects(as(db, who, (tx: any) => tx.query(`UPDATE shops SET subscription_status = 'active' , subscription_tier = 'pro' WHERE id = $1`, [ids.shopA])),
    /Only admins can change shop subscription settings/)
  await assert.rejects(as(db, who, (tx: any) => tx.query(`SELECT public.clone_vehicle_template($1, $2::uuid[])`, [ids.template, [ids.shopA]])),
    /Only admins can push vehicle templates/)
})

test('customer quote links and request forms keep working without signing in', async () => {
  const q = await as(db, anon, (tx: any) => one(tx, `SELECT public.get_public_quote($1) AS r`, [ids.quoteToken]))
  assert.ok(q.r)
  assert.equal(q.r.viewer_is_staff, false)
  const msgs = await as(db, anon, (tx: any) => one(tx, `SELECT public.get_public_quote_messages($1) AS r`, [ids.quoteToken]))
  assert.ok(Array.isArray(msgs.r))
  await as(db, anon, (tx: any) => tx.query(`INSERT INTO leads (shop_id, customer_name, customer_email, vehicle_id, vehicle_name, fulfillment_mode,
      selected_parts, parts_total, shipping_total, grand_total, estimated_lead_time_days, status, is_custom)
    VALUES ($1, 'New Customer', 'new@customers.example.test', 'veh', 'Truck', 'local', '[]', 0, 0, 0, 1, 'new', false)`, [ids.shopA]))
})
