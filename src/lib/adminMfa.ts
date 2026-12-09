// Platform admins sign in with a password and then an authenticator-app (TOTP)
// code. Supabase Auth records the result in the access token's `aal` claim:
// 'aal1' after the password alone, 'aal2' once a verified factor was used.
// The database and Edge Functions grant admin access only to aal2 sessions
// (see docs/admin-mfa.md); these rules only decide what the app shows.
//
// Pure functions: no Supabase client, so they are tested directly in
// tests/adminMfa.test.ts.

export const ADMIN_MFA_PATH = '/admin/security'

export type AssuranceLevel = 'aal1' | 'aal2'

export type Assurance = {
  // What the current session has proven.
  currentLevel: AssuranceLevel | null
  // What this user can reach: 'aal2' when they have a verified factor.
  nextLevel: AssuranceLevel | null
}

// What an admin must do before using admin tools.
//   not_required: not an admin (shop staff and everyone else are unaffected)
//   enroll:       admin with no verified authenticator yet
//   verify:       admin with an authenticator, session not yet verified
//   verified:     admin session passed the second factor
export type AdminMfaStep = 'not_required' | 'enroll' | 'verify' | 'verified'

type SessionLike = {
  access_token: string
  user: { id: string; factors?: { factor_type?: string; status?: string }[] | null }
} | null | undefined

function jwtClaims(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1]
  if (!part) return null
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64 + '='.repeat((4 - (base64.length % 4)) % 4)
    const bytes = Uint8Array.from(atob(padded), (c) => c.charCodeAt(0))
    const claims = JSON.parse(new TextDecoder().decode(bytes))
    return claims && typeof claims === 'object' ? claims as Record<string, unknown> : null
  } catch {
    return null
  }
}

// The same reading supabase.auth.mfa.getAuthenticatorAssuranceLevel() makes,
// done synchronously so route guards never render against a stale level.
export function assuranceFromSession(session: SessionLike): Assurance {
  if (!session) return { currentLevel: null, nextLevel: null }
  const claims = jwtClaims(session.access_token)
  const aal = claims?.sub === session.user.id ? claims?.aal : null
  const currentLevel = aal === 'aal1' || aal === 'aal2' ? aal : null
  const hasVerifiedFactor = (session.user.factors ?? []).some((f) => f?.status === 'verified')
  return { currentLevel, nextLevel: hasVerifiedFactor ? 'aal2' : 'aal1' }
}

export function adminMfaStep(role: string | null | undefined, assurance: Assurance): AdminMfaStep {
  if (role !== 'admin') return 'not_required'
  if (assurance.currentLevel === 'aal2') return 'verified'
  if (assurance.nextLevel === 'aal2') return 'verify'
  return 'enroll'
}

// Any account with a verified authenticator (in practice: admins) must enter a
// code before Supabase Auth accepts a password change from an aal1 session,
// including the recovery session a reset link opens. Password reset therefore
// never replaces the second factor.
export function passwordChangeNeedsCode(assurance: Assurance): boolean {
  return assurance.nextLevel === 'aal2' && assurance.currentLevel !== 'aal2'
}

// Accepts "123 456" or "123456"; returns the six digits or null.
export function normalizeTotpCode(input: string): string | null {
  const digits = input.replace(/[\s-]/g, '')
  return /^\d{6}$/.test(digits) ? digits : null
}

export function mfaErrorMessage(error: { message?: string; code?: string; status?: number } | null | undefined): string {
  const code = error?.code ?? ''
  const message = error?.message ?? ''
  if (code === 'mfa_verification_failed' || /invalid totp code|code.*(invalid|expired)/i.test(message)) {
    return 'That code did not match. Enter the current 6-digit code from your authenticator app.'
  }
  if (code === 'mfa_challenge_expired' || /challenge.*expired/i.test(message)) {
    return 'That code took too long. Enter the current code and try again.'
  }
  if (code === 'over_request_rate_limit' || error?.status === 429) {
    return 'Too many attempts. Wait a minute, then try again.'
  }
  if (code === 'mfa_totp_enroll_not_enabled' || code === 'mfa_totp_verify_not_enabled') {
    return 'Authenticator apps are turned off for this project. Contact the SpecPlus platform owner.'
  }
  return message || 'Something went wrong. Try again.'
}

// Supabase Auth's answer to a password change from an aal1 session of an
// account that has a verified authenticator.
export function isInsufficientAalError(error: { code?: string; message?: string } | null | undefined): boolean {
  return error?.code === 'insufficient_aal' || /AAL2 (session )?is required/i.test(error?.message ?? '')
}
