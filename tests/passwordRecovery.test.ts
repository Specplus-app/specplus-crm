// CRM password recovery (src/lib/passwordRecovery.ts): which recovery links
// unlock the new-password form, how expired/invalid links are reported, and
// that the "forgot password" confirmation never reveals whether an account exists.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const {
  FORGOT_PASSWORD_PATH,
  RESET_PASSWORD_PATH,
  forgotPasswordOutcome,
  isRecoverySessionError,
  parseRecoveryUrl,
  recoveryProblemMessage,
  recoveryRedirectUrl,
  resolveRecoveryState,
  shouldMoveToResetPage,
  validateNewPassword,
} = await import('../src/lib/passwordRecovery.ts')

const recoveryHash = '#access_token=tok-123&expires_at=9999999999&expires_in=3600&refresh_token=r1&token_type=bearer&type=recovery'
const expiredHash = '#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired'

test('recovery emails redirect to the reset page on the current origin', () => {
  assert.equal(RESET_PASSWORD_PATH, '/reset-password')
  assert.equal(FORGOT_PASSWORD_PATH, '/forgot-password')
  assert.equal(recoveryRedirectUrl('https://crm.specplus.app'), 'https://crm.specplus.app/reset-password')
  assert.equal(recoveryRedirectUrl('http://localhost:5173/'), 'http://localhost:5173/reset-password')
})

test('a Supabase recovery redirect is recognised', () => {
  assert.deepEqual(parseRecoveryUrl(recoveryHash, ''), { kind: 'recovery', accessToken: 'tok-123' })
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

test('a valid recovery link whose session Supabase accepted unlocks the form', () => {
  const url = parseRecoveryUrl(recoveryHash, '')
  const state = resolveRecoveryState({ url, session: { accessToken: 'tok-123', userId: 'u1' }, rememberedUserId: null })
  assert.deepEqual(state, { status: 'ready' })
})

test('a recovery link Supabase rejected does not unlock the form, even for a signed-in user', () => {
  const url = parseRecoveryUrl(recoveryHash, '')
  assert.deepEqual(
    resolveRecoveryState({ url, session: null, rememberedUserId: null }),
    { status: 'invalid', reason: 'invalid' },
  )
  // Supabase keeps an existing session when a URL token fails verification.
  assert.deepEqual(
    resolveRecoveryState({ url, session: { accessToken: 'normal-session', userId: 'u1' }, rememberedUserId: null }),
    { status: 'invalid', reason: 'invalid' },
  )
})

test('an expired link asks for a fresh one', () => {
  const url = parseRecoveryUrl(expiredHash, '')
  const state = resolveRecoveryState({ url, session: { accessToken: 'tok', userId: 'u1' }, rememberedUserId: 'u1' })
  assert.deepEqual(state, { status: 'invalid', reason: 'expired' })
  assert.match(recoveryProblemMessage('expired'), /expired/)
})

test('an unknown link error is reported as invalid', () => {
  const url = parseRecoveryUrl('#error=server_error&error_description=oops', '')
  assert.deepEqual(resolveRecoveryState({ url, session: null, rememberedUserId: null }), { status: 'invalid', reason: 'invalid' })
})

test('opening the reset page without a recovery link never shows the form', () => {
  const url = parseRecoveryUrl('', '')
  assert.deepEqual(resolveRecoveryState({ url, session: null, rememberedUserId: null }), { status: 'invalid', reason: 'missing' })
  // An ordinary signed-in session is not enough.
  assert.deepEqual(
    resolveRecoveryState({ url, session: { accessToken: 'normal', userId: 'u1' }, rememberedUserId: null }),
    { status: 'invalid', reason: 'missing' },
  )
  // A marker for another user does not carry over.
  assert.deepEqual(
    resolveRecoveryState({ url, session: { accessToken: 'normal', userId: 'u1' }, rememberedUserId: 'u2' }),
    { status: 'invalid', reason: 'missing' },
  )
})

test('reloading the reset page in the same tab keeps a verified recovery', () => {
  const url = parseRecoveryUrl('', '')
  assert.deepEqual(
    resolveRecoveryState({ url, session: { accessToken: 'refreshed', userId: 'u1' }, rememberedUserId: 'u1' }),
    { status: 'ready' },
  )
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
