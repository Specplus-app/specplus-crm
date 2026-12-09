// Customer photo pins ("Tap to Mark" in CustomBuildFlow).
//
// A pin is stored as an ordinary CustomPartBox with zero width and height:
// x/y is the tapped spot in photo percentages, and there are no outline points.
// That keeps it inside the existing selected_parts JSON (and every server-side
// allow-list of box keys: view, x, y, w, h, points), so no migration is needed.
// Drawn boxes always have a real size (the box tool rejects anything under 2%),
// and outlines carry 3+ points, so a zero-size box is never anything but a pin.
import type { CustomPartBox } from './supabase'

/**
 * A pin is drawn as a small dot centered on the tapped spot, so even a small
 * part (an emblem, a side marker) stays visible around it. The dot is
 * PIN_DOT_MIN_PX across at fit-to-screen zoom and grows slightly as the
 * customer zooms in, up to PIN_DOT_MAX_PX at PIN_DOT_FULL_SIZE_ZOOM. Its number
 * sits in a compact label beside it, never on top of the spot.
 */
export const PIN_DOT_MIN_PX = 6
export const PIN_DOT_MAX_PX = 10
export const PIN_DOT_FULL_SIZE_ZOOM = 3

/** Clickable area (screen px, square, centered on the spot): much larger than the dot. */
export const PIN_HIT_PX = 28

/** Gap (screen px) between the dot's edge and its number label. */
export const PIN_LABEL_GAP_PX = 2

/** Visible dot diameter (screen px) at a zoom level. */
export function pinDotPx(zoom: number): number {
  const z = zoom > 1 ? zoom : 1
  const t = Math.min(1, (z - 1) / (PIN_DOT_FULL_SIZE_ZOOM - 1))
  return Math.round((PIN_DOT_MIN_PX + (PIN_DOT_MAX_PX - PIN_DOT_MIN_PX) * t) * 10) / 10
}

/**
 * Where the number label's bottom-left corner sits, in screen px from the
 * pinned spot (x right, y up): just past the dot's upper-right edge, so the
 * label never covers the dot or the spot under it.
 */
export function pinLabelOffset(zoom: number): { x: number; y: number } {
  const r = pinDotPx(zoom) / 2
  return { x: r + PIN_LABEL_GAP_PX, y: r + PIN_LABEL_GAP_PX }
}

/**
 * How far a pointer may travel (screen px) between press and release and still
 * count as a tap. Anything more is a pan, and never drops a pin.
 */
export const PIN_TAP_SLOP_PX = 8

/** Longest press (ms) still treated as a tap rather than a press-and-hold. */
export const PIN_TAP_MAX_MS = 600

type Point = { x: number; y: number }

const clampPct = (n: number) => Math.max(0, Math.min(100, n))

/** The box stored for a pin placed at `point` (photo %) on `view`. */
export function pinBox(view: 'front' | 'rear', point: Point): CustomPartBox {
  return { view, x: clampPct(point.x), y: clampPct(point.y), w: 0, h: 0 }
}

/** Whether a stored box is a pin rather than a drawn box or outline. */
export function isPinBox(box: CustomPartBox | null | undefined): boolean {
  if (!box || typeof box !== 'object') return false
  if (Array.isArray(box.points) && box.points.length > 0) return false
  return Number(box.w) === 0 && Number(box.h) === 0 && Number.isFinite(Number(box.x)) && Number.isFinite(Number(box.y))
}

/**
 * Pin numbers (1, 2, 3...) for every pinned part, in the order the parts are
 * listed. Customer, lead, quote and build-sheet views all number from the same
 * selected_parts order, so the shop sees the same numbers the customer did.
 */
export function pinNumbers(parts: { id: string; box?: CustomPartBox | null }[]): Map<string, number> {
  const numbers = new Map<string, number>()
  for (const p of parts) {
    if (isPinBox(p.box)) numbers.set(p.id, numbers.size + 1)
  }
  return numbers
}

/**
 * CSS transform for a pin's hit area placed at its point (left/top) inside a
 * layer scaled by `zoom`: centers it on the point and cancels the layer's zoom,
 * so the dot inside stays centered on the spot and everything in it is sized
 * in screen pixels (pinDotPx, pinLabelOffset) at every zoom.
 */
export function pinTransform(zoom: number): string {
  const z = zoom > 0 ? zoom : 1
  return `translate(-50%, -50%) scale(${1 / z})`
}

/**
 * Whether a pointer gesture was a tap that should drop a pin: one finger, short,
 * and barely moved. Pans and pinches return false.
 */
export function isPinTap(gesture: {
  start: Point
  end: Point
  durationMs: number
  multiTouch: boolean
}): boolean {
  if (gesture.multiTouch) return false
  if (gesture.durationMs > PIN_TAP_MAX_MS) return false
  return Math.hypot(gesture.end.x - gesture.start.x, gesture.end.y - gesture.start.y) <= PIN_TAP_SLOP_PX
}
