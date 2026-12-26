// Optional notes and example photos for one gallery part. Shared by both
// pricing modes: the "Request a Quote" sheet and the priced part modal. Photos
// go to the private customer-uploads bucket under the request's upload session.
import { useState, type Dispatch, type SetStateAction } from 'react'
import { customerUploadError } from '../lib/customerPhotos'
import { type UploadSession, previewUrl, uploadImage } from '../lib/customerUploads'
import { QUOTE_REQUEST_MAX_PHOTOS } from '../lib/galleryQuoteRequest'
import { X, Image as ImageIcon } from 'lucide-react'

export default function PartNotesAndPhotos({
  shopId, uploadSession, notes, onNotesChange, photos, setPhotos, uploading, setUploading,
}: {
  shopId: string
  uploadSession: UploadSession
  notes: string
  onNotesChange: (notes: string) => void
  photos: string[]
  // An updater, not a value: uploads finish after later edits.
  setPhotos: Dispatch<SetStateAction<string[]>>
  // Held by the parent, which must not save while a photo is still uploading.
  uploading: boolean
  setUploading: (uploading: boolean) => void
}) {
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
    <>
      <div>
        <label htmlFor="part-notes" className="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-1.5">Notes (optional)</label>
        <textarea
          id="part-notes"
          value={notes}
          onChange={(e) => onNotesChange(e.target.value)}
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
                disabled={uploading}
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
    </>
  )
}
