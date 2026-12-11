import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate, useLocation, useNavigate } from 'react-router-dom'
import { AlertCircle, CheckCircle2, KeyRound, ShieldCheck, Smartphone, Trash2 } from 'lucide-react'
import { supabase } from '../lib/supabase'
import { useAuth } from '../lib/auth'
import { safeReturnPath } from '../lib/pushSupport'
import { ADMIN_MFA_PATH, adminMfaStep, mfaErrorMessage, normalizeTotpCode } from '../lib/adminMfa'
import AuthCard from '../components/AuthCard'
import { LoadingScreen } from '../components/LoadingScreen'

type TotpFactor = { id: string; friendly_name?: string; created_at: string }

const primaryButton =
  'w-full bg-metallic-gradient text-white font-bold tracking-wide shadow-glow-blue hover:brightness-110 border border-white/10 border-t-white/30 rounded-xl disabled:opacity-50 disabled:cursor-not-allowed text-sm py-2.5 transition-all'
const secondaryButton =
  'w-full text-sm font-semibold text-zinc-300 hover:text-white border border-white/10 hover:bg-white/5 rounded-xl py-2.5 transition-colors disabled:opacity-50'

function ErrorNote({ message }: { message: string }) {
  return (
    <div className="flex items-start gap-2 bg-red-950/50 border border-red-800 text-red-300 text-sm rounded-lg px-3 py-2.5" role="alert">
      <AlertCircle size={16} className="flex-shrink-0 mt-0.5" />
      <span>{message}</span>
    </div>
  )
}

function CodeInput({ value, onChange, autoFocus = true }: { value: string; onChange: (v: string) => void; autoFocus?: boolean }) {
  return (
    <div>
      <label htmlFor="totp-code" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">
        6-digit code
      </label>
      <div className="relative">
        <KeyRound size={16} className="absolute left-3 top-1/2 -translate-y-1/2 text-zinc-500" />
        <input
          id="totp-code"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={7}
          required
          autoFocus={autoFocus}
          className="w-full bg-obsidian-950 border border-white/10 text-white text-lg tracking-[0.3em] rounded-lg pl-10 pr-3 py-2.5 focus:outline-none focus:border-brand-500 focus:ring-2 focus:ring-brand-500/30 transition-colors placeholder:text-zinc-600"
          placeholder="123456"
        />
      </div>
    </div>
  )
}

async function verifiedTotpFactors(): Promise<TotpFactor[]> {
  const { data, error } = await supabase.auth.mfa.listFactors()
  if (error) throw error
  return (data?.all ?? [])
    .filter((f) => f.factor_type === 'totp' && f.status === 'verified')
    .map((f) => ({ id: f.id, friendly_name: f.friendly_name, created_at: f.created_at }))
}

// Enrolls a new authenticator: shows the QR code and secret, then verifies the
// first code, which also upgrades this session to aal2.
function EnrollPanel({ backup, onDone, onCancel }: { backup: boolean; onDone: () => void; onCancel?: () => void }) {
  const [enrollment, setEnrollment] = useState<{ id: string; qr: string; secret: string } | null>(null)
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const started = useRef(false)

  const start = useCallback(async () => {
    setError(null)
    setEnrollment(null)
    // Clear authenticators that were started but never confirmed, so an
    // abandoned setup does not block a new one.
    const { data: list } = await supabase.auth.mfa.listFactors()
    for (const f of list?.all ?? []) {
      if (f.factor_type === 'totp' && f.status !== 'verified') await supabase.auth.mfa.unenroll({ factorId: f.id })
    }
    const { data, error: enrollError } = await supabase.auth.mfa.enroll({
      factorType: 'totp',
      issuer: 'SpecPlus CRM',
      friendlyName: `${backup ? 'Backup authenticator' : 'Authenticator'} ${new Date().toISOString().slice(0, 19).replace('T', ' ')}`,
    })
    if (enrollError || !data) { setError(mfaErrorMessage(enrollError)); return }
    setEnrollment({ id: data.id, qr: data.totp.qr_code, secret: data.totp.secret })
  }, [backup])

  useEffect(() => {
    if (started.current) return
    started.current = true
    start()
  }, [start])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!enrollment) return
    const digits = normalizeTotpCode(code)
    if (!digits) { setError('Enter the 6-digit code from your authenticator app.'); return }
    setBusy(true)
    setError(null)
    const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId: enrollment.id, code: digits })
    setBusy(false)
    if (verifyError) { setError(mfaErrorMessage(verifyError)); setCode(''); return }
    onDone()
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="flex items-start gap-3">
        <Smartphone size={20} className="text-brand-400 flex-shrink-0 mt-0.5" />
        <div className="text-sm text-zinc-300 space-y-1">
          <p className="font-semibold text-white">{backup ? 'Add a backup authenticator' : 'Set up your authenticator app'}</p>
          <p>
            {backup
              ? 'Scan this with a second device or a password manager, so you can still sign in if you lose your phone.'
              : 'Admin accounts need a second step at sign-in. Scan this QR code with an authenticator app (Google Authenticator, 1Password, Authy, Microsoft Authenticator…), then enter the code it shows.'}
          </p>
        </div>
      </div>
      {error && <ErrorNote message={error} />}
      {!enrollment && !error && <p className="text-sm text-zinc-500">Preparing your QR code…</p>}
      {!enrollment && error && (
        <button type="button" className={secondaryButton} onClick={start}>Try again</button>
      )}
      {enrollment && (
        <>
          <div className="flex justify-center">
            <img src={enrollment.qr} alt="Authenticator QR code" className="w-48 h-48 bg-white rounded-lg p-2" />
          </div>
          <div>
            <p className="text-xs text-zinc-500 mb-1">Can't scan? Enter this key in the app instead:</p>
            <code className="block break-all text-xs text-zinc-200 bg-obsidian-950 border border-white/10 rounded-lg px-3 py-2 select-all">{enrollment.secret}</code>
          </div>
          <CodeInput value={code} onChange={setCode} />
          <button type="submit" disabled={busy} className={primaryButton}>
            {busy ? 'Checking…' : 'Verify and turn on'}
          </button>
        </>
      )}
      {onCancel && <button type="button" className={secondaryButton} onClick={onCancel}>Cancel</button>}
    </form>
  )
}

// Second step of sign-in for an admin who already has an authenticator.
function VerifyPanel({ onDone }: { onDone: () => void }) {
  const [factors, setFactors] = useState<TotpFactor[] | null>(null)
  const [factorId, setFactorId] = useState('')
  const [code, setCode] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    verifiedTotpFactors()
      .then((list) => { setFactors(list); setFactorId(list[0]?.id ?? '') })
      .catch((err) => { setFactors([]); setError(mfaErrorMessage(err)) })
  }, [])

  const submit = async (e: React.FormEvent) => {
    e.preventDefault()
    const digits = normalizeTotpCode(code)
    if (!digits) { setError('Enter the 6-digit code from your authenticator app.'); return }
    if (!factorId) return
    setBusy(true)
    setError(null)
    const { error: verifyError } = await supabase.auth.mfa.challengeAndVerify({ factorId, code: digits })
    setBusy(false)
    if (verifyError) { setError(mfaErrorMessage(verifyError)); setCode(''); return }
    onDone()
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="flex items-start gap-3">
        <ShieldCheck size={20} className="text-brand-400 flex-shrink-0 mt-0.5" />
        <p className="text-sm text-zinc-300">Enter the code from your authenticator app to open the admin tools.</p>
      </div>
      {error && <ErrorNote message={error} />}
      {factors && factors.length > 1 && (
        <div>
          <label htmlFor="factor" className="block text-xs font-semibold text-zinc-400 uppercase tracking-wider mb-2">Authenticator</label>
          <select
            id="factor"
            value={factorId}
            onChange={(e) => setFactorId(e.target.value)}
            className="w-full bg-obsidian-950 border border-white/10 text-white text-sm rounded-lg px-3 py-2.5"
          >
            {factors.map((f) => <option key={f.id} value={f.id}>{f.friendly_name || 'Authenticator'}</option>)}
          </select>
        </div>
      )}
      <CodeInput value={code} onChange={setCode} />
      <button type="submit" disabled={busy || !factors || !factorId} className={primaryButton}>
        {busy ? 'Checking…' : 'Verify'}
      </button>
      <p className="text-xs text-zinc-500">
        Lost your phone? Use a backup authenticator if you added one. Otherwise ask another SpecPlus admin or the
        platform owner to reset your authenticator; resetting your password does not skip this step.
      </p>
    </form>
  )
}

// For a verified admin: lists authenticators, adds a backup, removes one
// (never the last).
function ManagePanel({ onContinue }: { onContinue: () => void }) {
  const [factors, setFactors] = useState<TotpFactor[] | null>(null)
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)

  const load = useCallback(() => {
    verifiedTotpFactors().then(setFactors).catch((err) => setError(mfaErrorMessage(err)))
  }, [])
  useEffect(load, [load])

  const remove = async (factor: TotpFactor) => {
    if (!factors || factors.length < 2) return
    if (!window.confirm(`Remove "${factor.friendly_name || 'Authenticator'}"? Codes from that device will stop working.`)) return
    setError(null)
    setNotice(null)
    const { error: removeError } = await supabase.auth.mfa.unenroll({ factorId: factor.id })
    if (removeError) { setError(mfaErrorMessage(removeError)); return }
    setNotice('Authenticator removed.')
    load()
  }

  if (adding) {
    return (
      <EnrollPanel
        backup
        onDone={() => { setAdding(false); setNotice('Backup authenticator added.'); load() }}
        onCancel={() => setAdding(false)}
      />
    )
  }

  return (
    <div className="space-y-5">
      <div className="flex items-start gap-3">
        <ShieldCheck size={20} className="text-emerald-400 flex-shrink-0 mt-0.5" />
        <p className="text-sm text-zinc-300">Two-step sign-in is on for your admin account.</p>
      </div>
      {error && <ErrorNote message={error} />}
      {notice && (
        <div className="flex items-start gap-2 bg-emerald-950/40 border border-emerald-800 text-emerald-200 text-sm rounded-lg px-3 py-2.5" role="status">
          <CheckCircle2 size={16} className="flex-shrink-0 mt-0.5" />
          <span>{notice}</span>
        </div>
      )}
      <ul className="space-y-2">
        {(factors ?? []).map((f) => (
          <li key={f.id} className="flex items-center justify-between gap-3 bg-obsidian-950 border border-white/10 rounded-lg px-3 py-2">
            <div className="min-w-0">
              <p className="text-sm text-zinc-200 truncate">{f.friendly_name || 'Authenticator'}</p>
              <p className="text-xs text-zinc-500">Added {new Date(f.created_at).toLocaleDateString()}</p>
            </div>
            {factors && factors.length > 1 && (
              <button type="button" onClick={() => remove(f)} aria-label={`Remove ${f.friendly_name || 'authenticator'}`} className="text-zinc-500 hover:text-red-400 transition-colors">
                <Trash2 size={16} />
              </button>
            )}
          </li>
        ))}
      </ul>
      {factors && factors.length < 2 && (
        <p className="text-xs text-amber-300/90">
          Add a backup authenticator (a second phone or a password manager) so losing one device does not lock you out.
        </p>
      )}
      <button type="button" className={secondaryButton} onClick={() => setAdding(true)}>Add a backup authenticator</button>
      <button type="button" className={primaryButton} onClick={onContinue}>Continue to admin</button>
    </div>
  )
}

export default function AdminSecurityPage() {
  const { user, profile, loading, profileLoading, assurance, signOut } = useAuth()
  const navigate = useNavigate()
  const location = useLocation()
  const from = (location.state as { from?: unknown } | null)?.from
  const returnTo = (from !== ADMIN_MFA_PATH && safeReturnPath(from, 'admin')) || '/admin'
  // Set after a successful code; navigation waits until the upgraded session
  // has reached the auth context, so the admin guard sees aal2.
  const [continueAfterVerify, setContinueAfterVerify] = useState(false)
  const step = adminMfaStep(profile?.role, assurance)

  useEffect(() => {
    if (continueAfterVerify && step === 'verified') navigate(returnTo, { replace: true })
  }, [continueAfterVerify, step, navigate, returnTo])

  if (loading || profileLoading) return <LoadingScreen />
  if (!user) return <Navigate to="/login" replace state={{ from: ADMIN_MFA_PATH }} />
  if (!profile) return <LoadingScreen />
  if (profile.role !== 'admin') return <Navigate to="/dashboard" replace />

  const leave = async () => {
    await signOut()
    navigate('/login', { replace: true })
  }

  return (
    <AuthCard subtitle="Admin sign-in security">
      {step === 'enroll' && <EnrollPanel backup={false} onDone={() => setContinueAfterVerify(true)} />}
      {step === 'verify' && <VerifyPanel onDone={() => setContinueAfterVerify(true)} />}
      {step === 'verified' && <ManagePanel onContinue={() => navigate(returnTo)} />}
      {step !== 'verified' && (
        <p className="text-center text-xs text-zinc-500 mt-6">
          Signed in as <span className="text-zinc-300 break-all">{profile.email}</span> ·{' '}
          <button type="button" onClick={leave} className="text-brand-400 hover:text-brand-300 font-medium">Sign out</button>
        </p>
      )}
    </AuthCard>
  )
}
