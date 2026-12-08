// Password recovery for CRM staff, built on Supabase Auth's own recovery flow:
//   1. /forgot-password calls resetPasswordForEmail with redirectTo=<origin>/reset-password.
//   2. Supabase emails a one-time link. Opening it verifies the token on Supabase
//      and redirects to /reset-password#access_token=…&type=recovery (or, when
//      the link is expired/used, #error=access_denied&error_code=otp_expired…).
//   3. /reset-password only shows the new-password form when the session in the
//      browser came from that recovery redirect.
// Everything here is pure so it can be tested without a browser or Supabase.

export const FORGOT_PASSWORD_PATH = '/forgot-password'
export const RESET_PASSWORD_PATH = '/reset-password'
export const MIN_PASSWORD_LENGTH = 6

// Remembers, for this browser tab only, which user arrived through a valid
// recovery link, so reloading /reset-password does not lose the form.
export const RECOVERY_MARKER_KEY = 'specplus.passwordRecoveryUser'

export function recoveryRedirectUrl(origin: string): string {
  return `${origin.replace(/\/+$/, '')}${RESET_PASSWORD_PATH}`
}

export type RecoveryUrl =
  | { kind: 'recovery'; accessToken: string }
  | { kind: 'error'; code: string; description: string }
  | { kind: 'none' }

function paramsFrom(raw: string, prefix: string): URLSearchParams {
  return new URLSearchParams(raw.startsWith(prefix) ? raw.slice(prefix.length) : raw)
}

// Reads what Supabase put on the URL when it redirected back to the app. The
// hash is checked first (implicit flow); errors may also arrive in the query.
export function parseRecoveryUrl(hash: string, search: string): RecoveryUrl {
  const sources = [paramsFrom(hash ?? '', '#'), paramsFrom(search ?? '', '?')]
  for (const p of sources) {
    const error = p.get('error') || p.get('error_code') || p.get('error_description')
    if (error) {
      return {
        kind: 'error',
        code: p.get('error_code') || p.get('error') || 'unknown_error',
        description: p.get('error_description') || '',
      }
    }
  }
  for (const p of sources) {
    const accessToken = p.get('access_token')
    if (p.get('type') === 'recovery' && accessToken) return { kind: 'recovery', accessToken }
  }
  return { kind: 'none' }
}

// A recovery redirect that landed somewhere other than /reset-password (for
// example the Site URL fallback when the callback URL is not allow-listed)
// should still end on the reset form instead of silently signing the user in.
export function shouldMoveToResetPage(pathname: string, hash: string, search: string): boolean {
  if (pathname === RESET_PASSWORD_PATH) return false
  return parseRecoveryUrl(hash, search).kind === 'recovery'
}

export type RecoveryState =
  | { status: 'ready' }
  | { status: 'invalid'; reason: 'expired' | 'invalid' | 'missing' }

export function resolveRecoveryState(input: {
  url: RecoveryUrl
  session: { accessToken: string; userId: string } | null
  rememberedUserId: string | null
}): RecoveryState {
  const { url, session, rememberedUserId } = input
  if (url.kind === 'error') {
    return { status: 'invalid', reason: url.code === 'otp_expired' ? 'expired' : 'invalid' }
  }
  if (url.kind === 'recovery') {
    // Supabase only stores the URL's session once it has verified the token,
    // so the live session must be exactly the one the link delivered.
    return session && session.accessToken === url.accessToken
      ? { status: 'ready' }
      : { status: 'invalid', reason: 'invalid' }
  }
  if (session && rememberedUserId && rememberedUserId === session.userId) return { status: 'ready' }
  return { status: 'invalid', reason: 'missing' }
}

export function recoveryProblemMessage(reason: 'expired' | 'invalid' | 'missing'): string {
  switch (reason) {
    case 'expired':
      return 'This password reset link has expired or has already been used.'
    case 'invalid':
      return 'This password reset link is not valid.'
    default:
      return 'Open the password reset link from your email to choose a new password.'
  }
}

// Same confirmation whether or not the address has an account. Supabase does
// not reveal that either, but a per-address rate limit (429) could, so every
// server answer is treated as "sent". Only a request that never reached the
// server is reported, because nothing about the account can be learned from it.
export function forgotPasswordOutcome(
  error: { name?: string; status?: number } | null | undefined,
): 'sent' | 'unreachable' {
  if (!error) return 'sent'
  if (error.name === 'AuthRetryableFetchError' || error.status === 0) return 'unreachable'
  return 'sent'
}

export function validateNewPassword(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`
  }
  if (password !== confirm) return 'The passwords do not match.'
  return null
}

// updateUser failures that mean the recovery session itself is no longer usable.
export function isRecoverySessionError(error: { status?: number; code?: string; name?: string }): boolean {
  return (
    error.name === 'AuthSessionMissingError' ||
    error.status === 401 ||
    error.code === 'session_not_found' ||
    error.code === 'session_expired' ||
    error.code === 'bad_jwt'
  )
}
