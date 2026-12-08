import { ReactNode } from 'react'

// Same backdrop, logo and card as the sign-in page, for the password recovery pages.
export default function AuthCard({ subtitle, children }: { subtitle: string; children: ReactNode }) {
  return (
    <div className="dark-surface min-h-screen bg-obsidian-950 bg-radial-spotlight flex items-center justify-center px-4 py-10">
      <div className="absolute inset-0 overflow-hidden pointer-events-none">
        <div className="absolute top-0 left-1/4 w-96 h-96 bg-brand-600/10 rounded-full blur-3xl" />
        <div className="absolute bottom-0 right-1/4 w-96 h-96 bg-brand-800/10 rounded-full blur-3xl" />
      </div>
      <div className="relative w-full max-w-md">
        <div className="flex flex-col items-center mb-6">
          <img
            src="/Spec_Plus_Logo.png"
            alt="SpecPlus"
            className="h-28 sm:h-32 w-auto max-w-full object-contain mb-3 drop-shadow-lg"
          />
          <h1 className="sr-only">SpecPlus CRM</h1>
          <p className="text-sm text-zinc-500 text-center">{subtitle}</p>
        </div>
        <div className="bg-obsidian-900/50 backdrop-blur-xl border border-white/10 border-t-white/20 rounded-2xl shadow-glass-card p-8 w-full max-w-md relative z-10 animate-scale-in">
          {children}
        </div>
      </div>
    </div>
  )
}
