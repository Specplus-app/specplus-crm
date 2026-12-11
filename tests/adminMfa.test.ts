// Admin MFA in the app (src/lib/adminMfa.ts): which step the admin guard asks
// for (set up an authenticator, enter its code, or nothing), that shop staff
// are never asked, and that a password reset still needs the code for an
// account with an authenticator. Pure functions; no Supabase client.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const {
  ADMIN_MFA_PATH,
  adminMfaStep,
  assuranceFromSession,
  isInsufficientAalError,
  mfaErrorMessage,
  normalizeTotpCode,
  passwordChangeNeedsCode,
} = await import('../src/lib/adminMfa.ts')

function accessToken(claims: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url')
  return `${b64({ alg: 'HS256' })}.${b64(claims)}.sig`
}
const verifiedTotp = { factor_type: 'totp', status: 'verified' }
const unverifiedTotp = { factor_type: 'totp', status: 'unverified' }
const session = (aal: string, factors: object[] = [], sub = 'u1') =>
  ({ access_token: accessToken({ sub, aal, session_id: 's1' }), user: { id: 'u1', factors } })

test('an admin signed in with only a password and no authenticator must set one up', () => {
  const a = assuranceFromSession(session('aal1'))
  assert.deepEqual(a, { currentLevel: 'aal1', nextLevel: 'aal1' })
  assert.equal(adminMfaStep('admin', a), 'enroll')
  // A setup that was started but never confirmed does not count.
  assert.equal(adminMfaStep('admin', assuranceFromSession(session('aal1', [unverifiedTotp]))), 'enroll')
})

test('an admin signed in with only a password who has an authenticator must enter its code', () => {
  const a = assuranceFromSession(session('aal1', [verifiedTotp]))
  assert.deepEqual(a, { currentLevel: 'aal1', nextLevel: 'aal2' })
  assert.equal(adminMfaStep('admin', a), 'verify')
})

test('a verified admin goes straight to the admin tools', () => {
  const a = assuranceFromSession(session('aal2', [verifiedTotp]))
  assert.equal(adminMfaStep('admin', a), 'verified')
})

test('shop staff are never asked for an authenticator', () => {
  for (const s of [session('aal1'), session('aal1', [verifiedTotp]), session('aal2', [verifiedTotp])]) {
    assert.equal(adminMfaStep('shop_user', assuranceFromSession(s)), 'not_required')
  }
  assert.equal(adminMfaStep(null, assuranceFromSession(null)), 'not_required')
})

test('the level is read only from a token that belongs to the session user', () => {
  assert.equal(assuranceFromSession(session('aal2', [verifiedTotp], 'someone-else')).currentLevel, null)
  assert.equal(adminMfaStep('admin', assuranceFromSession(session('aal2', [verifiedTotp], 'someone-else'))), 'verify')
  assert.equal(assuranceFromSession({ access_token: 'not-a-jwt', user: { id: 'u1' } }).currentLevel, null)
  assert.equal(adminMfaStep('admin', assuranceFromSession({ access_token: 'not-a-jwt', user: { id: 'u1' } })), 'enroll')
})

test('a password reset asks for the code when the account has an authenticator', () => {
  assert.equal(passwordChangeNeedsCode(assuranceFromSession(session('aal1', [verifiedTotp]))), true)
  assert.equal(passwordChangeNeedsCode(assuranceFromSession(session('aal2', [verifiedTotp]))), false)
  // Shop staff without an authenticator reset exactly as before.
  assert.equal(passwordChangeNeedsCode(assuranceFromSession(session('aal1'))), false)
  assert.equal(isInsufficientAalError({ code: 'insufficient_aal' }), true)
  assert.equal(isInsufficientAalError({ message: 'AAL2 session is required to update email or password when MFA is enabled.' }), true)
  assert.equal(isInsufficientAalError({ code: 'weak_password', message: 'Password is too weak' }), false)
})

test('codes are six digits; spaces are ignored', () => {
  assert.equal(normalizeTotpCode('123456'), '123456')
  assert.equal(normalizeTotpCode(' 123 456 '), '123456')
  assert.equal(normalizeTotpCode('12345'), null)
  assert.equal(normalizeTotpCode('12345a'), null)
})

test('verification errors read plainly', () => {
  assert.match(mfaErrorMessage({ code: 'mfa_verification_failed', message: 'Invalid TOTP code entered' }), /did not match/)
  assert.match(mfaErrorMessage({ status: 429, message: 'rate limited' }), /Too many attempts/)
  assert.equal(ADMIN_MFA_PATH, '/admin/security')
})
