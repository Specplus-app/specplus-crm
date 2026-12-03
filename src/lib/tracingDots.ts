// Customer photo tracing (CustomBuildFlow): outline points live in photo
// percentages inside a layer that is scaled by the zoom level. These helpers
// keep the point markers and the "tap the first point to close" target a
// fixed size on screen, so zooming in to a small part no longer makes the
// dots cover it.

/** Visible dot diameters in screen pixels. */
export const TRACE_DOT_PX = 8
export const TRACE_FIRST_DOT_PX = 12

/**
 * Radius (screen px) around the first point that closes the outline: a 32px
 * touch target, much larger than the visible dot but small enough that a point
 * placed close to the start of a small part is still added, not taken as a close.
 */
export const TRACE_CLOSE_HIT_RADIUS_PX = 16

/**
 * CSS transform for a dot positioned at its point (left/top) inside the zoomed
 * layer: centers it on the point and cancels the layer's zoom so it renders at
 * the same on-screen size at every zoom level. The dot's center stays on the point.
 */
export function traceDotTransform(zoom: number): string {
  const z = zoom > 0 ? zoom : 1
  return `translate(-50%, -50%) scale(${1 / z})`
}

/**
 * Whether a tap at `tap` (photo %) lands on the outline's first point `first`
 * (photo %), measured in screen pixels on the currently displayed (zoomed)
 * overlay of size `overlayW` x `overlayH`, so the target is equally easy to hit
 * at every zoom level.
 */
export function isOnFirstPoint(
  tap: { x: number; y: number },
  first: { x: number; y: number },
  overlayW: number,
  overlayH: number,
  radiusPx: number = TRACE_CLOSE_HIT_RADIUS_PX,
): boolean {
  const dx = ((tap.x - first.x) / 100) * overlayW
  const dy = ((tap.y - first.y) / 100) * overlayH
  return Math.hypot(dx, dy) <= radiusPx
}
