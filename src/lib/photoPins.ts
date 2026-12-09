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
 * Pin marker width in screen pixels (height is 1.25x). The visible pin is
 * PIN_MIN_PX at fit-to-screen zoom so it covers little of the photo, and grows
 * modestly as the customer zooms in, up to PIN_PX at PIN_FULL_SIZE_ZOOM.
 * PIN_PX is also the size of the tap target wherever a pin is clickable.
 */
export const PIN_PX = 28
export const PIN_MIN_PX = 20
export const PIN_FULL_SIZE_ZOOM = 3

/** Visible pin width (screen px) at a zoom level. */
export function pinVisiblePx(zoom: number): number {
  const z = zoom > 1 ? zoom : 1
  const t = Math.min(1, (z - 1) / (PIN_FULL_SIZE_ZOOM - 1))
  return Math.round((PIN_MIN_PX + (PIN_PX - PIN_MIN_PX) * t) * 10) / 10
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
 * CSS transform for a pin marker placed at its point (left/top) inside a layer
 * scaled by `zoom`. Use with transform-origin "50% 100%": the marker's bottom
 * tip sits exactly on the point and the marker keeps the same on-screen size at
 * every zoom level. The visible pin inside it is sized with pinVisiblePx.
 */
export function pinTransform(zoom: number): string {
  const z = zoom > 0 ? zoom : 1
  return `translate(-50%, -100%) scale(${1 / z})`
}

/**
 * CSS transform for a part's name label anchored at its pin's point: beside the
 * pin's head instead of covering it, at the same on-screen size at every zoom.
 * Use with transform-origin "0 0".
 */
export function pinLabelTransform(zoom: number): string {
  const z = zoom > 0 ? zoom : 1
  const px = pinVisiblePx(z)
  return `scale(${1 / z}) translate(${Math.round(px / 2 + 3)}px, -${Math.round(px * 1.25)}px)`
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
