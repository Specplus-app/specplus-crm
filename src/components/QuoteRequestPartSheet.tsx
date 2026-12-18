// Customer sheet for one part of a "Request a Quote" gallery vehicle: supply a
// new part or paint mine, optional notes, optional example photos. No prices.
import { useState } from 'react'
import { customerUploadError } from '../lib/customerPhotos'
import { type UploadSession, previewUrl, uploadImage } from '../lib/customerUploads'
import { QUOTE_REQUEST_CHOICES, QUOTE_REQUEST_MAX_PHOTOS, type QuoteRequestChoice } from '../lib/galleryQuoteRequest'
import { X, Plus, Check, Trash2, Image as ImageIcon } from 'lucide-react'

export type QuoteRequestDetails = { type: QuoteRequestChoice; notes: string; photos: string[] }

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
  const [error, setError] = useState<string | null>(null)

  const handleFiles = async (files: FileList | null) => {
    if (!files || files.length === 0) return
    setError(null)
    const room = QUOTE_REQUEST_MAX_PHOTOS - photos.length
    const picked = Array.from(files).slice(0, Math.max(0, room))
    if (picked.length < files.length) setError(`You can add up to ${QUOTE_REQUEST_MAX_PHOTOS} photos per part.`)
    for (const file of picked) {
      const invalid = customerUploadError(file)
      if (invalid) { setError(invalid); continue }
      setUploading(true)
      const path = await uploadImage(shopId, uploadSession, file)
      setUploading(false)
      if (!path) { setError('Upload failed. Please try again.'); continue }
      setPhotos((prev) => (prev.includes(path) ? prev : [...prev, path]))
    }
  }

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

          <div>
            <label htmlFor="quote-request-notes" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Notes (optional)</label>
            <textarea
              id="quote-request-notes"
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              rows={3}
              className="w-full bg-obsidian-950/80 border border-white/10 text-slate-100 placeholder-slate-600 rounded-xl px-4 py-3 focus:outline-none focus:border-cobalt-500/50 focus:ring-2 focus:ring-cobalt-500/20 transition-all resize-none"
              placeholder="Color, finish, damage, or anything the shop should know."
            />
          </div>

          <div>
            <p className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Example photos (optional)</p>
            {error && <p className="text-xs text-red-400 mb-2">{error}</p>}
            <div className="grid grid-cols-3 gap-2">
              {photos.map((path, i) => {
                const url = previewUrl(path)
                return (
                  <div key={path} className="relative aspect-square rounded-lg overflow-hidden border border-white/10 bg-obsidian-950/60">
                    {url ? (
                      <img src={url} alt={`Example photo ${i + 1}`} className="w-full h-full object-cover" />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center"><ImageIcon size={18} className="text-slate-500" /></div>
                    )}
                    <button
                      type="button"
                      onClick={() => setPhotos((prev) => prev.filter((p) => p !== path))}
                      className="absolute top-1 right-1 bg-obsidian-950/80 hover:bg-obsidian-950 text-white rounded-full p-1 transition-colors"
                      aria-label={`Remove example photo ${i + 1}`}
                    >
                      <X size={12} />
                    </button>
                  </div>
                )
              })}
              {photos.length < QUOTE_REQUEST_MAX_PHOTOS && (
                <label className="aspect-square flex flex-col items-center justify-center border border-dashed border-white/15 rounded-lg cursor-pointer hover:bg-white/5 transition-colors text-center px-1">
                  {uploading ? (
                    <div className="w-5 h-5 border-2 border-white/15 border-t-cobalt-400 rounded-full animate-spin" />
                  ) : (
                    <>
                      <ImageIcon size={18} className="text-slate-500 mb-1" />
                      <span className="text-[11px] text-slate-400 leading-tight">Add photo</span>
                    </>
                  )}
                  <input
                    type="file"
                    multiple
                    accept="image/jpeg,image/png,image/webp,image/heic,image/heif"
                    className="hidden"
                    aria-label="Add example photos"
                    onChange={(e) => { handleFiles(e.target.files); e.target.value = '' }}
                  />
                </label>
              )}
            </div>
            <p className="text-[11px] text-slate-500 mt-1.5">Not required. Add a photo of a finish you like or of your part.</p>
          </div>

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
