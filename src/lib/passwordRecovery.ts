// Password recovery for CRM staff, built on Supabase Auth's own recovery flow:
//   1. /forgot-password calls resetPasswordForEmail with redirectTo=<origin>/reset-password.
//   2. Supabase emails a one-time link. Opening it verifies the token on Supabase
//      and redirects to /reset-password#access_token=…&type=recovery (or, when
//      the link is expired/used, #error=access_denied&error_code=otp_expired…).
//   3. /reset-password only shows the new-password form while the browser holds
//      the exact Supabase session that recovery redirect created.
// Everything here is pure so it can be tested without a browser or Supabase.

export const FORGOT_PASSWORD_PATH = '/forgot-password'
export const RESET_PASSWORD_PATH = '/reset-password'
export const MIN_PASSWORD_LENGTH = 6

// Remembers, for this browser tab only, which recovery session the form is
// bound to, so reloading /reset-password does not lose the form.
export const RECOVERY_MARKER_KEY = 'specplus.passwordRecoverySession'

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

// ---------------------------------------------------------------------------
// Binding the form to one recovery session
// ---------------------------------------------------------------------------

// A Supabase access token carries `session_id`, which stays the same across
// token refreshes and is new for every sign-in. The form is bound to it, so
// signing out, switching accounts, or signing back into the same account in a
// new session all end the recovery.
export type RecoveryBinding = { userId: string; sessionId: string }

export type LiveSession = { accessToken: string; userId: string }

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

// Identifies the Supabase session an access token belongs to. Only used to
// compare tokens the auth client already verified, never to trust a token.
export function recoveryBindingFor(session: LiveSession | null | undefined): RecoveryBinding | null {
  if (!session?.accessToken || !session.userId) return null
  const claims = jwtClaims(session.accessToken)
  const sessionId = claims?.session_id
  if (typeof sessionId !== 'string' || !sessionId) return null
  if (claims?.sub !== session.userId) return null
  return { userId: session.userId, sessionId }
}

export function isSameRecoverySession(binding: RecoveryBinding, session: LiveSession | null | undefined): boolean {
  const current = recoveryBindingFor(session)
  return !!current && current.userId === binding.userId && current.sessionId === binding.sessionId
}

export function serializeRecoveryMarker(binding: RecoveryBinding): string {
  return JSON.stringify({ userId: binding.userId, sessionId: binding.sessionId })
}

export function parseRecoveryMarker(raw: string | null | undefined): RecoveryBinding | null {
  if (!raw) return null
  try {
    const value = JSON.parse(raw)
    if (typeof value?.userId === 'string' && value.userId && typeof value?.sessionId === 'string' && value.sessionId) {
      return { userId: value.userId, sessionId: value.sessionId }
    }
  } catch { /* not ours */ }
  return null
}

export type RecoveryProblem = 'expired' | 'invalid' | 'missing' | 'ended'

export type RecoveryState =
  | { status: 'ready'; binding: RecoveryBinding }
  | { status: 'invalid'; reason: RecoveryProblem }

export function resolveRecoveryState(input: {
  url: RecoveryUrl
  session: LiveSession | null
  remembered: RecoveryBinding | null
}): RecoveryState {
  const { url, session, remembered } = input
  if (url.kind === 'error') {
    return { status: 'invalid', reason: url.code === 'otp_expired' ? 'expired' : 'invalid' }
  }
  if (url.kind === 'recovery') {
    // Supabase only stores the URL's session once it has verified the token,
    // so the live session must be exactly the one the link delivered.
    const binding = session && session.accessToken === url.accessToken ? recoveryBindingFor(session) : null
    return binding ? { status: 'ready', binding } : { status: 'invalid', reason: 'invalid' }
  }
  // Reload in the same tab: only the remembered recovery session counts, not
  // any session for the same user.
  if (remembered && isSameRecoverySession(remembered, session)) return { status: 'ready', binding: remembered }
  return { status: 'invalid', reason: 'missing' }
}

export function recoveryProblemMessage(reason: RecoveryProblem): string {
  switch (reason) {
    case 'expired':
      return 'This password reset link has expired or has already been used.'
    case 'invalid':
      return 'This password reset link is not valid.'
    case 'ended':
      return 'Your password reset session ended because you signed out or signed in again. Request a new link to continue.'
    default:
      return 'Open the password reset link from your email to choose a new password.'
  }
}

// ---------------------------------------------------------------------------
// Submitting the new password
// ---------------------------------------------------------------------------

// The update is sent with the bound session's own access token rather than
// through the shared auth client, so it can never apply to whichever session
// the client happens to hold when the request goes out.
export function recoveryAccessToken(binding: RecoveryBinding, current: LiveSession | null | undefined): string | null {
  return current && isSameRecoverySession(binding, current) ? current.accessToken : null
}

export function passwordUpdateRequest(input: {
  supabaseUrl: string
  anonKey: string
  accessToken: string
  password: string
}): { url: string; init: { method: 'PUT'; headers: Record<string, string>; body: string } } {
  return {
    url: `${input.supabaseUrl.replace(/\/+$/, '')}/auth/v1/user`,
    init: {
      method: 'PUT',
      headers: {
        apikey: input.anonKey,
        Authorization: `Bearer ${input.accessToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ password: input.password }),
    },
  }
}

// Ends every session of the user (including the recovery one) with that same token.
export function recoveryLogoutRequest(input: {
  supabaseUrl: string
  anonKey: string
  accessToken: string
}): { url: string; init: { method: 'POST'; headers: Record<string, string> } } {
  return {
    url: `${input.supabaseUrl.replace(/\/+$/, '')}/auth/v1/logout?scope=global`,
    init: {
      method: 'POST',
      headers: { apikey: input.anonKey, Authorization: `Bearer ${input.accessToken}` },
    },
  }
}

export type AuthFailure = { status: number; code?: string; message: string }

export function authFailureFromResponse(status: number, body: unknown): AuthFailure {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const code = typeof b.error_code === 'string' ? b.error_code : typeof b.code === 'string' ? b.code : undefined
  const message = [b.msg, b.message, b.error_description, b.error].find((v) => typeof v === 'string' && v) as string | undefined
  return { status, code, message: message ?? `Could not update your password (${status}).` }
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

// Update failures that mean the recovery session itself is no longer usable.
export function isRecoverySessionError(error: { status?: number; code?: string; name?: string }): boolean {
  return (
    error.name === 'AuthSessionMissingError' ||
    error.status === 401 ||
    error.code === 'session_not_found' ||
    error.code === 'session_expired' ||
    error.code === 'refresh_token_not_found' ||
    error.code === 'bad_jwt' ||
    error.code === 'no_authorization'
  )
}
