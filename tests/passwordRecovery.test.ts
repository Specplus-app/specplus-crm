// CRM password recovery (src/lib/passwordRecovery.ts): which recovery links
// unlock the new-password form, how the form stays bound to the one Supabase
// session the link created, how expired/invalid links are reported, and that
// the "forgot password" confirmation never reveals whether an account exists.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const {
  FORGOT_PASSWORD_PATH,
  RESET_PASSWORD_PATH,
  authFailureFromResponse,
  forgotPasswordOutcome,
  isRecoverySessionError,
  isSameRecoverySession,
  parseRecoveryMarker,
  parseRecoveryUrl,
  passwordUpdateRequest,
  recoveryAccessToken,
  recoveryBindingFor,
  recoveryLogoutRequest,
  recoveryProblemMessage,
  recoveryRedirectUrl,
  resolveRecoveryState,
  serializeRecoveryMarker,
  shouldMoveToResetPage,
  validateNewPassword,
} = await import('../src/lib/passwordRecovery.ts')

// Unsigned stand-ins for Supabase access tokens: only the claims matter here,
// because the auth client has already verified any token the page compares.
function token(sub: string, sessionId: string | undefined, nonce = 'a'): string {
  const enc = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url')
  const claims: Record<string, unknown> = { sub, role: 'authenticated', nonce }
  if (sessionId !== undefined) claims.session_id = sessionId
  return `${enc({ alg: 'HS256', typ: 'JWT' })}.${enc(claims)}.sig`
}

const alice = 'user-alice'
const bob = 'user-bob'
const recoveryToken = token(alice, 'sess-recovery')
const recoverySession = { accessToken: recoveryToken, userId: alice }
const binding = { userId: alice, sessionId: 'sess-recovery' }
const recoveryHash = `#access_token=${recoveryToken}&expires_at=9999999999&expires_in=3600&refresh_token=r1&token_type=bearer&type=recovery`
const expiredHash = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'

test('recovery emails redirect to the reset page on the current origin', () => {
  assert.equal(RESET_PASSWORD_PATH, '/reset-password')
  assert.equal(FORGOT_PASSWORD_PATH, '/forgot-password')
  assert.equal(recoveryRedirectUrl('https://crm.specplus.app'), 'https://crm.specplus.app/reset-password')
  assert.equal(recoveryRedirectUrl('http://localhost:5173/'), 'http://localhost:5173/reset-password')
})

test('a Supabase recovery redirect is recognised', () => {
  assert.deepEqual(parseRecoveryUrl(recoveryHash, ''), { kind: 'recovery', accessToken: recoveryToken })
})

test('other sign-in redirects are not treated as recovery', () => {
  assert.deepEqual(parseRecoveryUrl('#access_token=tok&type=signup', ''), { kind: 'none' })
  assert.deepEqual(parseRecoveryUrl('#access_token=tok&type=magiclink', ''), { kind: 'none' })
  assert.deepEqual(parseRecoveryUrl('#type=recovery', ''), { kind: 'none' })
  assert.deepEqual(parseRecoveryUrl('', ''), { kind: 'none' })
})

test('expired or invalid links are read from the hash or the query string', () => {
  assert.deepEqual(parseRecoveryUrl(expiredHash, ''), {
    kind: 'error',
    code: 'otp_expired',
    description: 'Email link is invalid or has expired',
  })
  assert.deepEqual(parseRecoveryUrl('', '?error=access_denied&error_description=Bad+link'), {
    kind: 'error',
    code: 'access_denied',
    description: 'Bad link',
  })
})

test('the binding is the session id from the access token, not just the user', () => {
  assert.deepEqual(recoveryBindingFor(recoverySession), binding)
  // A refreshed token for the same session keeps the same binding.
  assert.deepEqual(recoveryBindingFor({ accessToken: token(alice, 'sess-recovery', 'refreshed'), userId: alice }), binding)
  // Tokens without a session id, for another user, or malformed, cannot be bound.
  assert.equal(recoveryBindingFor({ accessToken: token(alice, undefined), userId: alice }), null)
  assert.equal(recoveryBindingFor({ accessToken: token(bob, 'sess-recovery'), userId: alice }), null)
  assert.equal(recoveryBindingFor({ accessToken: 'not-a-jwt', userId: alice }), null)
  assert.equal(recoveryBindingFor(null), null)
})

test('a valid recovery link whose session Supabase accepted unlocks the form for that session', () => {
  const url = parseRecoveryUrl(recoveryHash, '')
  assert.deepEqual(resolveRecoveryState({ url, session: recoverySession, remembered: null }), { status: 'ready', binding })
})

test('a recovery link Supabase rejected does not unlock the form, even for a signed-in user', () => {
  const url = parseRecoveryUrl(recoveryHash, '')
  assert.deepEqual(resolveRecoveryState({ url, session: null, remembered: null }), { status: 'invalid', reason: 'invalid' })
  // Supabase keeps an existing session when a URL token fails verification.
  const normal = { accessToken: token(alice, 'sess-normal'), userId: alice }
  assert.deepEqual(resolveRecoveryState({ url, session: normal, remembered: null }), { status: 'invalid', reason: 'invalid' })
})

test('an expired link asks for a fresh one', () => {
  const url = parseRecoveryUrl(expiredHash, '')
  const state = resolveRecoveryState({ url, session: recoverySession, remembered: binding })
  assert.deepEqual(state, { status: 'invalid', reason: 'expired' })
  assert.match(recoveryProblemMessage('expired'), /expired/)
})

test('an unknown link error is reported as invalid', () => {
  const url = parseRecoveryUrl('#error=server_error&error_description=oops', '')
  assert.deepEqual(resolveRecoveryState({ url, session: null, remembered: null }), { status: 'invalid', reason: 'invalid' })
})

test('opening the reset page without a recovery link never shows the form', () => {
  const url = parseRecoveryUrl('', '')
  assert.deepEqual(resolveRecoveryState({ url, session: null, remembered: null }), { status: 'invalid', reason: 'missing' })
  // An ordinary signed-in session is not enough.
  const normal = { accessToken: token(alice, 'sess-normal'), userId: alice }
  assert.deepEqual(resolveRecoveryState({ url, session: normal, remembered: null }), { status: 'invalid', reason: 'missing' })
})

test('reloading the reset page in the same tab keeps the same recovery session', () => {
  const url = parseRecoveryUrl('', '')
  const refreshed = { accessToken: token(alice, 'sess-recovery', 'refreshed'), userId: alice }
  const remembered = parseRecoveryMarker(serializeRecoveryMarker(binding))
  assert.deepEqual(remembered, binding)
  assert.deepEqual(resolveRecoveryState({ url, session: refreshed, remembered }), { status: 'ready', binding })
})

test('the reload marker only accepts a full session binding', () => {
  assert.equal(parseRecoveryMarker(null), null)
  assert.equal(parseRecoveryMarker(''), null)
  // The bare user id an earlier build stored is not enough.
  assert.equal(parseRecoveryMarker(alice), null)
  assert.equal(parseRecoveryMarker(JSON.stringify({ userId: alice })), null)
  assert.equal(parseRecoveryMarker(JSON.stringify({ userId: alice, sessionId: '' })), null)
})

// Regression: switching accounts while the form is open.
test('switching to another account while the form is open ends the recovery', () => {
  const bobSession = { accessToken: token(bob, 'sess-bob'), userId: bob }
  assert.equal(isSameRecoverySession(binding, bobSession), false)
  // Submitting would have no token to send, so the update cannot reach Bob's session.
  assert.equal(recoveryAccessToken(binding, bobSession), null)
  // A reload with Bob signed in does not bring the form back either.
  assert.deepEqual(
    resolveRecoveryState({ url: parseRecoveryUrl('', ''), session: bobSession, remembered: binding }),
    { status: 'invalid', reason: 'missing' },
  )
  assert.match(recoveryProblemMessage('ended'), /signed in again/)
})

// Regression: signing back into the same account in a new session.
test('signing back into the same account in a new session ends the recovery', () => {
  const freshAlice = { accessToken: token(alice, 'sess-new-login'), userId: alice }
  assert.equal(isSameRecoverySession(binding, freshAlice), false)
  assert.equal(recoveryAccessToken(binding, freshAlice), null)
  assert.deepEqual(
    resolveRecoveryState({ url: parseRecoveryUrl('', ''), session: freshAlice, remembered: binding }),
    { status: 'invalid', reason: 'missing' },
  )
})

test('signing out while the form is open ends the recovery', () => {
  assert.equal(isSameRecoverySession(binding, null), false)
  assert.equal(recoveryAccessToken(binding, null), null)
})

test('submission uses only the bound session’s current token', () => {
  const refreshedToken = token(alice, 'sess-recovery', 'refreshed')
  assert.equal(recoveryAccessToken(binding, { accessToken: refreshedToken, userId: alice }), refreshedToken)

  const req = passwordUpdateRequest({ supabaseUrl: 'https://proj.supabase.co/', anonKey: 'anon', accessToken: refreshedToken, password: 'new-secret' })
  assert.equal(req.url, 'https://proj.supabase.co/auth/v1/user')
  assert.equal(req.init.method, 'PUT')
  assert.equal(req.init.headers.Authorization, `Bearer ${refreshedToken}`)
  assert.equal(req.init.headers.apikey, 'anon')
  assert.deepEqual(JSON.parse(req.init.body), { password: 'new-secret' })

  const out = recoveryLogoutRequest({ supabaseUrl: 'https://proj.supabase.co', anonKey: 'anon', accessToken: refreshedToken })
  assert.equal(out.url, 'https://proj.supabase.co/auth/v1/logout?scope=global')
  assert.equal(out.init.headers.Authorization, `Bearer ${refreshedToken}`)
})

test('update failures from Supabase are mapped for the form', () => {
  const gone = authFailureFromResponse(403, { code: 403, error_code: 'session_not_found', msg: 'Session from session_id claim in JWT does not exist' })
  assert.equal(gone.code, 'session_not_found')
  assert.equal(isRecoverySessionError(gone), true)

  const same = authFailureFromResponse(422, { code: 422, error_code: 'same_password', msg: 'New password should be different from the old password.' })
  assert.equal(isRecoverySessionError(same), false)
  assert.equal(same.message, 'New password should be different from the old password.')

  assert.match(authFailureFromResponse(500, null).message, /500/)
})

test('a recovery redirect that lands elsewhere is moved to the reset page', () => {
  assert.equal(shouldMoveToResetPage('/', recoveryHash, ''), true)
  assert.equal(shouldMoveToResetPage('/login', recoveryHash, ''), true)
  assert.equal(shouldMoveToResetPage('/reset-password', recoveryHash, ''), false)
  // Customer quote links and other pages are untouched.
  assert.equal(shouldMoveToResetPage('/fastheadlights', '', ''), false)
  assert.equal(shouldMoveToResetPage('/q/abc', '', '?x=1'), false)
  assert.equal(shouldMoveToResetPage('/', expiredHash, ''), false)
  assert.equal(shouldMoveToResetPage('/', '#access_token=tok&type=signup', ''), false)
})

test('the forgot-password confirmation is the same whether or not the account exists', () => {
  assert.equal(forgotPasswordOutcome(null), 'sent')
  // Per-address rate limits and other server answers must not reveal anything.
  assert.equal(forgotPasswordOutcome({ name: 'AuthApiError', status: 429 }), 'sent')
  assert.equal(forgotPasswordOutcome({ name: 'AuthApiError', status: 400 }), 'sent')
  assert.equal(forgotPasswordOutcome({ name: 'AuthApiError', status: 500 }), 'sent')
  // A request that never reached the server can safely be retried.
  assert.equal(forgotPasswordOutcome({ name: 'AuthRetryableFetchError', status: 0 }), 'unreachable')
})

test('new passwords must be long enough and match', () => {
  assert.match(validateNewPassword('abc', 'abc') ?? '', /at least 6/)
  assert.match(validateNewPassword('abcdef', 'abcdeg') ?? '', /do not match/)
  assert.equal(validateNewPassword('abcdef', 'abcdef'), null)
})

test('an expired recovery session sends the user back to request a new link', () => {
  assert.equal(isRecoverySessionError({ name: 'AuthSessionMissingError', status: 400 }), true)
  assert.equal(isRecoverySessionError({ status: 401 }), true)
  assert.equal(isRecoverySessionError({ status: 403, code: 'session_not_found' }), true)
  assert.equal(isRecoverySessionError({ status: 422, code: 'same_password' }), false)
  assert.equal(isRecoverySessionError({ status: 422, code: 'weak_password' }), false)
})
