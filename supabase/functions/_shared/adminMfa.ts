// Platform admins must pass a second factor (a TOTP authenticator code) before
// any admin data or action. Supabase Auth records that in the access token's
// `aal` claim: 'aal1' after a password alone, 'aal2' after a verified factor.
//
// Call these only AFTER auth.getUser(token) has accepted the token. getUser has
// the Auth server validate the token's signature and session; this module only
// reads claims from a token that has already been validated.

export const ADMIN_MFA_REQUIRED = {
  error: 'Verify your authenticator code to use admin tools.',
  code: 'mfa_required',
} as const

function tokenClaims(token: string): Record<string, unknown> | null {
  const part = token.split('.')[1]
  if (!part) return null
  try {
    const base64 = part.replace(/-/g, '+').replace(/_/g, '/')
    const padded = base64.padEnd(Math.ceil(base64.length / 4) * 4, '=')
    const claims = JSON.parse(atob(padded))
    return claims && typeof claims === 'object' ? claims as Record<string, unknown> : null
  } catch {
    return null
  }
}

export function sessionAssuranceLevel(token: string): string | null {
  const aal = tokenClaims(token)?.aal
  return typeof aal === 'string' ? aal : null
}

// True when the validated token belongs to userId and its session passed the
// second factor.
export function adminSessionVerified(token: string, userId: string): boolean {
  const claims = tokenClaims(token)
  return !!claims && claims.sub === userId && claims.aal === 'aal2'
}
