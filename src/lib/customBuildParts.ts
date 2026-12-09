// The selected_parts entries a customer's custom-build request is submitted
// with (CustomBuildFlow). Pins, boxes and outlines all travel in `box`.
import type { CustomPartBox, PartEntry } from './supabase'

export type CustomBuildItem = {
  id: string
  name: string
  type: 'new' | 'send'
  notes: string
  reference_image_path: string | null
  box: CustomPartBox
}

export function customBuildPartEntries(items: CustomBuildItem[]): PartEntry[] {
  return items.map((it) => ({
    id: it.id,
    name: it.name,
    type: it.type,
    price: 0,
    priced: false,
    highlight_color: it.type === 'new' ? 'blue' : 'green',
    notes: it.notes.trim() || null,
    reference_image_path: it.reference_image_path,
    box: it.box,
  }))
}
