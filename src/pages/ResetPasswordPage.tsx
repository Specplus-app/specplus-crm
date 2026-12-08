import { useEffect, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Lock, Eye, EyeOff, AlertCircle } from 'lucide-react'
import { supabase, initialRecoveryUrl } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import {
  FORGOT_PASSWORD_PATH,
  MIN_PASSWORD_LENGTH,
  RECOVERY_MARKER_KEY,
  authFailureFromResponse,
  isRecoverySessionError,
  isSameRecoverySession,
  parseRecoveryMarker,
  passwordUpdateRequest,
  recoveryAccessToken,
  recoveryLogoutRequest,
  recoveryProblemMessage,
  resolveRecoveryState,
  serializeRecoveryMarker,
  validateNewPassword,
  type LiveSession,
  type RecoveryBinding,
  type RecoveryProblem,
  type RecoveryState,
} from '../lib/passwordRecovery'
import AuthCard from '../components/AuthCard'

const SUPABASE_URL = import.meta.env.VITE_SUPABASE_URL as string
const SUPABASE_ANON_KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string

function readMarker(): RecoveryBinding | null {
  try { return parseRecoveryMarker(window.sessionStorage.getItem(RECOVERY_MARKER_KEY)) } catch { return null }
}

function writeMarker(binding: RecoveryBinding | null) {
  try {
    if (binding) window.sessionStorage.setItem(RECOVERY_MARKER_KEY, serializeRecoveryMarker(binding))
    else window.sessionStorage.removeItem(RECOVERY_MARKER_KEY)
  } catch { /* storage unavailable: a reload will just ask for a new link */ }
}

function liveSession(session: { access_token: string; user: { id: string } } | null | undefined): LiveSession | null {
  return session ? { accessToken: session.access_token, userId: session.user.id } : null
}

export default function ResetPasswordPage() {
  const { session } = useAuth()
  const navigate = useNavigate()
  // Decided from the session the app finished loading with (AppRoutes waits
  // for that) and the URL Supabase redirected to; bound to that one session.
  const [state, setState] = useState<RecoveryState>(() => resolveRecoveryState({
    url: initialRecoveryUrl,
    session: liveSession(session),
    remembered: readMarker(),
  }))
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const endRecovery = (reason: RecoveryProblem) => {
    writeMarker(null)
    setSubmitting(false)
    setState({ status: 'invalid', reason })
  }

  useEffect(() => {
    if (state.status === 'ready') writeMarker(state.binding)
    else if (state.status === 'invalid') writeMarker(null)
  }, [state])

  // Token refreshes keep the same session id; signing out, switching account
  // (in this or another tab) or signing in again does not.
  // Set once the password is saved, so our own sign-out is not reported as a lost session.
  const completed = useRef(false)
  useEffect(() => {
    if (completed.current) return
    if (state.status === 'ready' && !isSameRecoverySession(state.binding, liveSession(session))) {
      endRecovery('ended')
    }
  }, [session, state])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (state.status !== 'ready') return
    const binding = state.binding
    const problem = validateNewPassword(password, confirm)
    if (problem) { setError(problem); return }
    setError(null)
    setSubmitting(true)

    // Re-read the session right before sending and use only the bound
    // session's own token, so the update cannot land on another session.
    const { data: { session: current } } = await supabase.auth.getSession()
    const accessToken = recoveryAccessToken(binding, liveSession(current))
    if (!accessToken) { endRecovery('ended'); return }

    const request = passwordUpdateRequest({ supabaseUrl: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, accessToken, password })
    let response: Response
    try {
      response = await fetch(request.url, request.init)
    } catch {
      setSubmitting(false)
      setError('We could not reach the server. Check your connection and try again.')
      return
    }
    if (!response.ok) {
      const failure = authFailureFromResponse(response.status, await response.json().catch(() => null))
      if (isRecoverySessionError(failure)) { endRecovery('expired'); return }
      setSubmitting(false)
      setError(failure.message)
      return
    }

    completed.current = true
    // End every session of this user, starting from the recovery one, so the
    // new password is needed to get back in.
    const logout = recoveryLogoutRequest({ supabaseUrl: SUPABASE_URL, anonKey: SUPABASE_ANON_KEY, accessToken })
    await fetch(logout.url, logout.init).catch(() => null)
    writeMarker(null)
    // Clear this tab's copy of the recovery session; never touch a session
    // that belongs to a different account.
    const { data: { session: after } } = await supabase.auth.getSession()
    if (!after || after.user.id === binding.userId) await supabase.auth.signOut({ scope: 'local' })
    navigate('/login', { replace: true, state: { notice: 'Your password has been updated. Sign in with your new password.' } })
  }

  if (state.status === 'invalid') {
    return (
      <AuthCard subtitle="Reset your password">
        <div className="space-y-5">
          <div className="flex items-start gap-2 bg-red-950/50 border border-red-800 text-red-300 text-sm rounded-lg px-3 py-2.5" role="alert">
            <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
            <span>{recoveryProblemMessage(state.reason)}</span>
          </div>
          <Link
            to={FORGOT_PASSWORD_PATH}
            className="block text-center w-full bg-metallic-gradient text-white font-bold tracking-wide shadow-glow-blue hover:brightness-110 border border-white/10 border-t-white/30 rounded-xl text-sm py-2.5 transition-all"
          >
            Request a new reset link
          </Link>
        </div>
        <p className="text-center text-xs text-zinc-500 mt-6">
          <Link to="/login" className="text-brand-400 hover:text-brand-300 font-medium">Back to sign in</Link>
        </p>
      </AuthCard>
    )
  }

  const inputClass =
    'w-full bg-obsidian-950 border border-white/10 text-white text-sm rounded-lg pl-10 pr-10 py-2.5 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 transition-colors placeholder:text-zinc-600'

  return (
    <AuthCard subtitle="Choose a new password">
      <form onSubmit={handleSubmit} className="space-y-5">
        {session?.user.email && (
          <p className="text-sm text-zinc-400">Setting a new password for <strong className="text-zinc-200 break-all">{session.user.email}</strong>.</p>
        )}
        {error && (
          <div className="flex items-start gap-2 bg-red-950/50 border border-red-800 text-red-300 text-sm rounded-lg px-3 py-2.5">
            <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
            <span>{error}</span>
          </div>
        )}
        <div>
          <label htmlFor="new-password" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
            New password
          </label>
          <div className="relative">
            <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              id="new-password"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              required
              autoFocus
              minLength={MIN_PASSWORD_LENGTH}
              autoComplete="new-password"
              className={inputClass}
              placeholder="••••••••"
            />
            <button
              type="button"
              onClick={() => setShowPassword(!showPassword)}
              aria-label={showPassword ? 'Hide password' : 'Show password'}
              className="absolute right-3 top-1/2 -translate-y-1/2 text-zinc-500 hover:text-zinc-300 transition-colors"
            >
              {showPassword ? <EyeOff size={16} /> : <Eye size={16} />}
            </button>
          </div>
          <p className="text-xs text-zinc-600 mt-2">At least {MIN_PASSWORD_LENGTH} characters.</p>
        </div>
        <div>
          <label htmlFor="confirm-password" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
            Confirm new password
          </label>
          <div className="relative">
            <Lock size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
            <input
              id="confirm-password"
              type={showPassword ? 'text' : 'password'}
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
              minLength={MIN_PASSWORD_LENGTH}
              autoComplete="new-password"
              className={inputClass}
              placeholder="••••••••"
            />
          </div>
        </div>
        <button
          type="submit"
          disabled={submitting}
          className="w-full bg-metallic-gradient text-white font-bold tracking-wide shadow-glow-blue hover:brightness-110 border border-white/10 border-t-white/30 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed text-sm py-2.5 transition-all"
        >
          {submitting ? 'Saving…' : 'Save new password'}
        </button>
      </form>
    </AuthCard>
  )
}
