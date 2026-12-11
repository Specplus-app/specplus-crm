// Admin MFA in the Edge Functions: the real handlers of admin-create-user,
// admin-impersonate, send-quote and bootstrap-admin run in Node with Deno,
// Supabase and Resend mocked. An admin signed in with only a password (aal1)
// is refused; an admin whose session passed the authenticator code (aal2) is
// served; shop staff are unchanged. No email is sent, no database is touched.
import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'

registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier.startsWith('npm:@supabase/supabase-js')) {
      return { url: new URL('./helpers/supabaseMock.mjs', import.meta.url).href, shortCircuit: true }
    }
    return nextResolve(specifier, context)
  },
})

type Handler = (req: Request) => Promise<Response>
let lastHandler: Handler | null = null
const env: Record<string, string> = {
  SUPABASE_URL: 'https://example.invalid',
  SUPABASE_ANON_KEY: 'anon-key',
  SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
  RESEND_API_KEY: 're_test',
}
;(globalThis as Record<string, unknown>).Deno = {
  env: { get: (k: string) => env[k] },
  serve: (h: Handler) => { lastHandler = h },
}

const emails: unknown[] = []
const realFetch = globalThis.fetch
globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
  if (String(input).startsWith('https://api.resend.com/')) {
    emails.push(JSON.parse(String(init?.body)))
    return new Response('{"id":"e1"}', { status: 200 })
  }
  return realFetch(input as RequestInfo, init)
}) as typeof fetch

async function load(path: string): Promise<Handler> {
  lastHandler = null
  await import(path)
  assert.ok(lastHandler, `${path} did not register a handler`)
  return lastHandler!
}
const createUser = await load('../supabase/functions/admin-create-user/index.ts')
const impersonate = await load('../supabase/functions/admin-impersonate/index.ts')
const sendQuote = await load('../supabase/functions/send-quote/index.ts')
const bootstrapAdmin = await load('../supabase/functions/bootstrap-admin/index.ts')

// Shaped like a Supabase access token. Signature checking is the Auth server's
// job (auth.getUser, mocked here); the functions only read the claims after it.
function token(sub: string, aal: 'aal1' | 'aal2'): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'HS256', typ: 'JWT' })}.${b64({ sub, aal, role: 'authenticated', session_id: `s-${sub}` })}.signature`
}
const ADMIN_PASSWORD_ONLY = token('admin-1', 'aal1')
const ADMIN_VERIFIED = token('admin-1', 'aal2')
const STAFF = token('staff-1', 'aal1')
// A verified token of someone else does not make the admin verified.
const OTHER_USER_AAL2 = token('staff-1', 'aal2')

const QUOTE_ID = '11111111-1111-4111-8111-111111111111'

type State = {
  users: Record<string, { id: string }>
  tables: Record<string, Record<string, unknown>[]>
  rpcCalls: { name: string }[]
  authCalls?: { name: string }[]
  updates?: unknown[]
}
let state: State

beforeEach(() => {
  emails.length = 0
  state = {
    users: {
      [ADMIN_PASSWORD_ONLY]: { id: 'admin-1' },
      [ADMIN_VERIFIED]: { id: 'admin-1' },
      [STAFF]: { id: 'staff-1' },
      // Mocked getUser accepts it as admin-1, as a mismatched token would be
      // if the claims were not checked against the user.
      [OTHER_USER_AAL2]: { id: 'admin-1' },
    },
    tables: {
      profiles: [
        { id: 'admin-1', role: 'admin', shop_id: null, email: 'admin@example.test' },
        { id: 'staff-1', role: 'shop_user', shop_id: 'shop-a', email: 'staff@example.test' },
      ],
      quotes: [{
        id: QUOTE_ID, lead_id: 'lead-1', shop_id: 'shop-a', status: 'draft', revision_number: 1,
        public_token: '22222222-2222-4222-8222-222222222222', grand_total: 650, expires_at: null,
        selected_parts: [{ id: 'bumper', price: 650 }], custom_line_items: [],
      }],
      leads: [{ id: 'lead-1', customer_name: 'Pat', customer_email: 'pat@example.test', vehicle_name: 'Truck', is_custom: false }],
      shops: [{ id: 'shop-a', name: 'Shop A', contact_email: 'shop@example.test', subscription_status: 'active', trial_ends_at: null, is_lifetime_free: false }],
    },
    rpcCalls: [],
  }
  ;(globalThis as Record<string, unknown>).__supabaseMock = state
})

async function call(handler: Handler, bearer: string, body: unknown) {
  const resp = await handler(new Request('https://fn.invalid/fn', {
    method: 'POST',
    headers: { Authorization: `Bearer ${bearer}`, 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))
  return { status: resp.status, body: await resp.json() as Record<string, unknown> }
}

const newUser = { email: 'new@example.test', password: 'a-long-password', full_name: 'New Staff', shop_id: 'shop-a' }

// ---------------------------------------------------------------------------
// Admin signed in with only a password
// ---------------------------------------------------------------------------

test('admin-create-user refuses a password-only admin before creating anyone', async () => {
  const r = await call(createUser, ADMIN_PASSWORD_ONLY, newUser)
  assert.equal(r.status, 403)
  assert.equal(r.body.code, 'mfa_required')
  assert.equal(state.authCalls, undefined)
  assert.equal(state.updates, undefined)
})

test('admin-impersonate refuses a password-only admin before minting a session', async () => {
  const r = await call(impersonate, ADMIN_PASSWORD_ONLY, { target_user_id: 'staff-1' })
  assert.equal(r.status, 403)
  assert.equal(r.body.code, 'mfa_required')
  assert.equal(r.body.access_token, undefined)
  assert.equal(state.authCalls, undefined)
})

test('send-quote refuses a password-only admin before any email', async () => {
  const r = await call(sendQuote, ADMIN_PASSWORD_ONLY, { quoteId: QUOTE_ID })
  assert.equal(r.status, 403)
  assert.equal(r.body.code, 'mfa_required')
  assert.equal(emails.length, 0)
  assert.equal(state.rpcCalls.length, 0)
})

test("an aal2 token whose subject is not the signed-in admin does not count", async () => {
  const r = await call(createUser, OTHER_USER_AAL2, newUser)
  assert.equal(r.status, 403)
  assert.equal(r.body.code, 'mfa_required')
})

// ---------------------------------------------------------------------------
// Admin whose session passed the authenticator code
// ---------------------------------------------------------------------------

test('admin-create-user serves a verified admin', async () => {
  const r = await call(createUser, ADMIN_VERIFIED, newUser)
  assert.equal(r.status, 200)
  assert.equal(r.body.success, true)
  assert.deepEqual(state.authCalls?.map((c) => c.name), ['createUser'])
})

test('admin-impersonate serves a verified admin', async () => {
  const r = await call(impersonate, ADMIN_VERIFIED, { target_user_id: 'staff-1' })
  assert.equal(r.status, 200)
  assert.equal(r.body.access_token, 'impersonated-access')
})

test('send-quote serves a verified admin', async () => {
  const r = await call(sendQuote, ADMIN_VERIFIED, { quoteId: QUOTE_ID })
  assert.equal(r.status, 200)
  assert.equal(emails.length, 1)
  assert.deepEqual(state.rpcCalls.map((c) => c.name), ['mark_quote_sent'])
})

// ---------------------------------------------------------------------------
// Shop staff: unchanged
// ---------------------------------------------------------------------------

test('shop staff with a password-only session still send their own quotes', async () => {
  const r = await call(sendQuote, STAFF, { quoteId: QUOTE_ID })
  assert.equal(r.status, 200)
  assert.equal(emails.length, 1)
})

test('shop staff still cannot use the admin functions', async () => {
  const created = await call(createUser, STAFF, newUser)
  assert.equal(created.status, 403)
  assert.equal(created.body.error, 'Only admins can create users')
  const imp = await call(impersonate, STAFF, { target_user_id: 'admin-1' })
  assert.equal(imp.status, 403)
  assert.equal(imp.body.error, 'Only admins can impersonate')
  assert.equal(state.authCalls, undefined)
})

// ---------------------------------------------------------------------------
// bootstrap-admin cannot mint a second admin
// ---------------------------------------------------------------------------

test('bootstrap-admin refuses once any admin exists, including several', async () => {
  for (const admins of [1, 2]) {
    state.tables.profiles = Array.from({ length: admins }, (_, i) => ({ id: `admin-${i}`, role: 'admin' }))
    state.authCalls = undefined
    const r = await call(bootstrapAdmin, 'none', { email: 'attacker@example.test', password: 'a-long-password' })
    assert.equal(r.status, 400, `${admins} admin(s)`)
    assert.equal(state.authCalls, undefined)
  }
})
