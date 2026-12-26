// "Request a Quote" mode for gallery vehicles (vehicles.quote_only).
//
// The customer taps the vehicle's hotspots as usual, but sees no prices. For
// each part they choose to have the shop supply a new part or paint their own,
// and may add notes and example photos. Parts are submitted unpriced
// (`priced: false`), so partNeedsPrice() flags them for the shop exactly like
// custom-build areas, and the shop prices each one from the lead with the
// existing "Price this part" editor.
//
// Pure helpers only (no Supabase client), shared by the app and tests.
import type { PartEntry, ShipSize } from './supabase'

export type QuoteRequestChoice = 'new' | 'send'

// Customer-facing wording for the two choices.
export const QUOTE_REQUEST_CHOICES: readonly { value: QuoteRequestChoice; label: string; hint: string }[] = [
  { value: 'new', label: 'Supply a new part', hint: 'The shop sources a new part and paints it.' },
  { value: 'send', label: 'Paint my part', hint: 'You bring or ship your own part to be painted.' },
]

export function quoteRequestChoiceLabel(type: QuoteRequestChoice): string {
  return type === 'new' ? 'Supply a new part' : 'Paint my part'
}

// Optional notes and example photos a customer attaches to one gallery part, in
// either pricing mode.
export type PartAttachments = { notes: string; photos: string[] }

// Example photos are optional. This only caps how many one part can carry.
export const QUOTE_REQUEST_MAX_PHOTOS = 4

export type QuoteRequestItem = {
  id: string
  name: string
  type: QuoteRequestChoice
  notes: string
  photo_paths: string[]
  highlight_color?: string
  ship_size?: ShipSize
  lead_time_days?: number
}

// The selected_parts entries a quote-only gallery request is submitted with.
// Unpriced (`price: 0, priced: false`), not $0 priced parts. Groups are not
// carried over: group pricing ("already purchased") does not apply when the
// shop quotes each part.
export function quoteRequestPartEntries(items: QuoteRequestItem[]): PartEntry[] {
  return items.map((it) => {
    const photos = Array.from(new Set(it.photo_paths.filter((p) => typeof p === 'string' && p.length > 0)))
    return {
      id: it.id,
      name: it.name,
      type: it.type,
      price: 0,
      priced: false,
      quote_request: true,
      highlight_color: it.type === 'new' ? 'blue' : 'green',
      notes: it.notes.trim() || null,
      reference_image_path: photos[0] ?? null,
      reference_image_paths: photos,
      ...(it.ship_size ? { ship_size: it.ship_size } : {}),
      ...(typeof it.lead_time_days === 'number' ? { lead_time_days: it.lead_time_days } : {}),
    }
  })
}

// A quote-only request carries no customer-facing totals. The shop's pricing
// fills them in.
export const QUOTE_REQUEST_LEAD_TOTALS = Object.freeze({
  parts_total: 0,
  shipping_total: 0,
  grand_total: 0,
  estimated_lead_time_days: 0,
})

export function isQuoteRequestPart(part: Pick<PartEntry, 'quote_request'> | null | undefined): boolean {
  return part?.quote_request === true
}

export function isQuoteRequestLead(lead: { is_custom: boolean; selected_parts: PartEntry[] | null | undefined }): boolean {
  return !lead.is_custom && Array.isArray(lead.selected_parts) && lead.selected_parts.some(isQuoteRequestPart)
}

// Every reference photo on a part, first one first, without duplicates. Covers
// custom-build parts (reference_image_path only) and quote requests
// (reference_image_paths).
export function partReferencePhotos(part: Pick<PartEntry, 'reference_image_path' | 'reference_image_paths'>): string[] {
  const all = [part.reference_image_path, ...(Array.isArray(part.reference_image_paths) ? part.reference_image_paths : [])]
  return Array.from(new Set(all.filter((p): p is string => typeof p === 'string' && p.length > 0)))
}

type AttachmentFields = Pick<PartEntry, 'notes' | 'reference_image_path' | 'reference_image_paths'>

// The notes and photos already on a part, and nothing else. Used to put them
// back when staff remove a part while editing a build and then re-add it.
export function attachmentFieldsOf(part: PartEntry | null | undefined): AttachmentFields {
  const out: AttachmentFields = {}
  if (part?.notes !== undefined) out.notes = part.notes
  if (part?.reference_image_path !== undefined) out.reference_image_path = part.reference_image_path
  if (part?.reference_image_paths !== undefined) out.reference_image_paths = part.reference_image_paths
  return out
}

// "Show Prices" parts are submitted exactly as configured and priced. A part
// with notes or photos also carries them, in the same fields a quote request
// uses; a part without them is unchanged.
export function pricedPartEntries(parts: PartEntry[], attachments: ReadonlyMap<string, PartAttachments>): PartEntry[] {
  return parts.map((part) => {
    const a = attachments.get(part.id)
    const notes = a?.notes.trim() ?? ''
    const photos = Array.from(new Set(a?.photos ?? []))
    return {
      ...part,
      ...(notes ? { notes } : {}),
      ...(photos.length > 0 ? { reference_image_path: photos[0], reference_image_paths: photos } : {}),
    }
  })
}

export type GalleryTotals = {
  parts_total: number
  shipping_total: number
  grand_total: number
  estimated_lead_time_days: number
}

// The build fields of a gallery lead, for either pricing mode. The upload key,
// which proves the request owns its photos, is sent only when there are any.
export function galleryLeadBuild({ quoteOnly, parts, attachments, totals, uploadKey }: {
  quoteOnly: boolean
  parts: PartEntry[]
  attachments: ReadonlyMap<string, PartAttachments>
  totals: GalleryTotals
  uploadKey: string
}): GalleryTotals & { selected_parts: PartEntry[]; upload_key?: string } {
  const selected_parts = quoteOnly
    ? quoteRequestPartEntries(parts.map((p) => ({
        id: p.id, name: p.name, type: p.type,
        notes: attachments.get(p.id)?.notes ?? '', photo_paths: attachments.get(p.id)?.photos ?? [],
        ship_size: p.ship_size, lead_time_days: p.lead_time_days,
      })))
    : pricedPartEntries(parts, attachments)
  const hasPhotos = selected_parts.some((p) => partReferencePhotos(p).length > 0)
  return {
    selected_parts,
    ...(quoteOnly ? QUOTE_REQUEST_LEAD_TOTALS : totals),
    ...(hasPhotos ? { upload_key: uploadKey } : {}),
  }
}

// Fields "Price this part" sets. Applying them to a part leaves its identity,
// shape, notes and photos untouched.
const PRICING_FIELDS = [
  'name', 'type', 'part_cost', 'paint_price', 'ship_size', 'lead_time_days', 'price', 'highlight_color', 'priced',
] as const satisfies readonly (keyof PartEntry)[]

export function pricingOf(part: PartEntry): Partial<PartEntry> {
  const out: Partial<PartEntry> = {}
  for (const key of PRICING_FIELDS) {
    if (part[key] !== undefined) (out as Record<string, unknown>)[key] = part[key]
  }
  return out
}

// Applies a priced part to the line with the same id, in place. Never adds a
// line: if no line matches, the list is returned unchanged (same length).
export function applyPartPricing(parts: PartEntry[], priced: PartEntry): PartEntry[] {
  const pricing = pricingOf(priced)
  return parts.map((p) => (p.id === priced.id ? { ...p, ...pricing } : p))
}
