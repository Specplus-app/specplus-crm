// Customer sheet for one part of a "Request a Quote" gallery vehicle: supply a
// new part or paint mine, optional notes, optional example photos. No prices.
import { useState } from 'react'
import PartNotesAndPhotos from './PartNotesAndPhotos'
import { type UploadSession } from '../lib/customerUploads'
import { QUOTE_REQUEST_CHOICES, type PartAttachments, type QuoteRequestChoice } from '../lib/galleryQuoteRequest'
import { X, Plus, Check, Trash2 } from 'lucide-react'

export type QuoteRequestDetails = PartAttachments & { type: QuoteRequestChoice }

export default function QuoteRequestPartSheet({
  partName, shopId, uploadSession, initial, onSave, onRemove, onClose,
}: {
  partName: string
  shopId: string
  uploadSession: UploadSession
  // null when the part is being added; its saved details when editing.
  initial: QuoteRequestDetails | null
  onSave: (details: QuoteRequestDetails) => void
  onRemove?: () => void
  onClose: () => void
}) {
  const [type, setType] = useState<QuoteRequestChoice | null>(initial?.type ?? null)
  const [notes, setNotes] = useState(initial?.notes ?? '')
  const [photos, setPhotos] = useState<string[]>(initial?.photos ?? [])
  const [uploading, setUploading] = useState(false)

  return (
    <div className="dark-surface fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/70 backdrop-blur-sm sm:p-4" onClick={onClose}>
      <div
        role="dialog"
        aria-label={`Request a quote for ${partName}`}
        className="bg-obsidian-900/95 backdrop-blur-xl border border-white/10 border-t-white/20 rounded-t-2xl sm:rounded-2xl shadow-glass-card w-full max-w-lg max-h-[92vh] overflow-y-auto animate-scale-in"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between p-5 border-b border-white/10">
          <div className="min-w-0">
            <p className="text-[11px] uppercase tracking-wider text-slate-500">Request a quote</p>
            <h2 className="text-lg font-bold text-white truncate">{partName}</h2>
          </div>
          <button onClick={onClose} className="text-slate-500 hover:text-slate-300 transition-colors" aria-label="Close">
            <X size={20} />
          </button>
        </div>

        <div className="p-5 space-y-5">
          <div>
            <p className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">What do you need?</p>
            <div className="grid grid-cols-1 gap-2" role="radiogroup" aria-label="What do you need?">
              {QUOTE_REQUEST_CHOICES.map((c) => {
                const active = type === c.value
                return (
                  <button
                    key={c.value}
                    type="button"
                    role="radio"
                    aria-checked={active}
                    onClick={() => setType(c.value)}
                    className={`text-left rounded-xl border px-4 py-3 transition-colors flex items-start gap-3 ${
                      active ? 'border-cobalt-500/70 bg-cobalt-600/20' : 'border-white/10 bg-obsidian-950/60 hover:border-white/20'
                    }`}
                  >
                    <span className={`mt-0.5 w-5 h-5 rounded-full border flex items-center justify-center flex-shrink-0 ${active ? 'bg-cobalt-500 border-cobalt-400' : 'border-white/25'}`}>
                      {active && <Check size={12} className="text-white" />}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-slate-100">{c.label}</span>
                      <span className="block text-xs text-slate-400 mt-0.5">{c.hint}</span>
                    </span>
                  </button>
                )
              })}
            </div>
          </div>

          <PartNotesAndPhotos
            shopId={shopId}
            uploadSession={uploadSession}
            notes={notes}
            onNotesChange={setNotes}
            photos={photos}
            setPhotos={setPhotos}
            uploading={uploading}
            setUploading={setUploading}
          />

          <div className="flex items-center justify-between gap-2 pt-3 border-t border-white/10">
            {onRemove ? (
              <button type="button" onClick={onRemove} className="flex items-center gap-1.5 px-3 py-2.5 rounded-lg text-sm font-medium text-red-300 hover:text-red-200 transition-colors">
                <Trash2 size={15} /> Remove
              </button>
            ) : <span />}
            <button
              type="button"
              onClick={() => type && onSave({ type, notes, photos })}
              disabled={!type || uploading}
              className="bg-metallic-gradient text-white font-semibold text-sm rounded-xl px-5 py-2.5 shadow-glow-blue hover:brightness-110 disabled:opacity-50 disabled:hover:brightness-100 transition-all flex items-center gap-2"
            >
              {initial ? <Check size={16} /> : <Plus size={16} />}
              {initial ? 'Save' : 'Add to request'}
            </button>
          </div>
        </div>
      </div>
    </div>
  )
}
