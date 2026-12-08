import { useEffect, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { Lock, Eye, EyeOff, AlertCircle } from 'lucide-react'
import { supabase, initialRecoveryUrl } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import {
  FORGOT_PASSWORD_PATH,
  MIN_PASSWORD_LENGTH,
  RECOVERY_MARKER_KEY,
  isRecoverySessionError,
  recoveryProblemMessage,
  resolveRecoveryState,
  validateNewPassword,
  type RecoveryState,
} from '../lib/passwordRecovery'
import AuthCard from '../components/AuthCard'

function readMarker(): string | null {
  try { return window.sessionStorage.getItem(RECOVERY_MARKER_KEY) } catch { return null }
}

function writeMarker(userId: string | null) {
  try {
    if (userId) window.sessionStorage.setItem(RECOVERY_MARKER_KEY, userId)
    else window.sessionStorage.removeItem(RECOVERY_MARKER_KEY)
  } catch { /* storage unavailable: a reload will just ask for a new link */ }
}

export default function ResetPasswordPage() {
  const { session } = useAuth()
  const navigate = useNavigate()
  // Decided once, from the session the app finished loading with (AppRoutes
  // waits for that) and the URL Supabase redirected to.
  const [state, setState] = useState<RecoveryState>(() => resolveRecoveryState({
    url: initialRecoveryUrl,
    session: session ? { accessToken: session.access_token, userId: session.user.id } : null,
    rememberedUserId: readMarker(),
  }))
  const [password, setPassword] = useState('')
  const [confirm, setConfirm] = useState('')
  const [showPassword, setShowPassword] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (state.status === 'ready' && session) writeMarker(session.user.id)
    // Only the first decision matters; later token refreshes change the session object.
  }, [state.status])

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    const problem = validateNewPassword(password, confirm)
    if (problem) { setError(problem); return }
    setError(null)
    setSubmitting(true)
    const { error: updateError } = await supabase.auth.updateUser({ password })
    if (updateError) {
      setSubmitting(false)
      if (isRecoverySessionError(updateError)) {
        writeMarker(null)
        setState({ status: 'invalid', reason: 'expired' })
        return
      }
      setError(updateError.message)
      return
    }
    writeMarker(null)
    // End the recovery session everywhere so the new password is needed to get back in.
    await supabase.auth.signOut()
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
