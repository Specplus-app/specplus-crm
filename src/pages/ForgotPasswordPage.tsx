import { useState } from 'react'
import { Link, useLocation } from 'react-router-dom'
import { Mail, AlertCircle, CheckCircle2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { forgotPasswordOutcome, recoveryRedirectUrl } from '../lib/passwordRecovery'
import AuthCard from '../components/AuthCard'

export default function ForgotPasswordPage() {
  const location = useLocation()
  const initialEmail = (location.state as { email?: unknown } | null)?.email
  const [email, setEmail] = useState(typeof initialEmail === 'string' ? initialEmail : '')
  const [sentTo, setSentTo] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [submitting, setSubmitting] = useState(false)

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)
    setSubmitting(true)
    const address = email.trim()
    const { error: resetError } = await supabase.auth.resetPasswordForEmail(address, {
      redirectTo: recoveryRedirectUrl(window.location.origin),
    })
    setSubmitting(false)
    if (forgotPasswordOutcome(resetError) === 'unreachable') {
      setError('We could not reach the server. Check your connection and try again.')
      return
    }
    if (resetError) console.warn('Password reset request:', resetError.message)
    setSentTo(address)
  }

  return (
    <AuthCard subtitle="Reset your password">
      {sentTo ? (
        <div className="space-y-5" role="status">
          <div className="flex items-start gap-2 bg-emerald-950/40 border border-emerald-800 text-emerald-200 text-sm rounded-lg px-3 py-2.5">
            <CheckCircle2 size={16} className="flex-shrink-0 mt-0.5" />
            <span>
              If an account exists for <strong className="break-all">{sentTo}</strong>, we've sent a link to reset its
              password. The link can be used once and expires after a short time.
            </span>
          </div>
          <p className="text-xs text-zinc-500">Didn't get it? Check your spam folder, or wait a minute and request another link.</p>
          <button
            type="button"
            onClick={() => setSentTo(null)}
            className="w-full border border-white/10 text-zinc-200 hover:bg-white/5 rounded-xl text-sm py-2.5 transition-colors"
          >
            Send another link
          </button>
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="space-y-5">
          <p className="text-sm text-zinc-400">Enter the email you sign in with and we'll send you a link to choose a new password.</p>
          {error && (
            <div className="flex items-start gap-2 bg-red-950/50 border border-red-800 text-red-300 text-sm rounded-lg px-3 py-2.5">
              <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
              <span>{error}</span>
            </div>
          )}
          <div>
            <label htmlFor="email" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
              Email
            </label>
            <div className="relative">
              <Mail size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
              <input
                id="email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
                autoFocus
                autoComplete="email"
                className="w-full bg-obsidian-950 border border-white/10 text-white text-sm rounded-lg pl-10 pr-3 py-2.5 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 transition-colors placeholder:text-zinc-600"
                placeholder="you@shop.com"
              />
            </div>
          </div>
          <button
            type="submit"
            disabled={submitting}
            className="w-full bg-metallic-gradient text-white font-bold tracking-wide shadow-glow-blue hover:brightness-110 border border-white/10 border-t-white/30 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed text-sm py-2.5 transition-all"
          >
            {submitting ? 'Sending…' : 'Send reset link'}
          </button>
        </form>
      )}
      <p className="text-center text-xs text-zinc-500 mt-6">
        <Link to="/login" className="text-brand-400 hover:text-brand-300 font-medium">Back to sign in</Link>
      </p>
    </AuthCard>
  )
}
