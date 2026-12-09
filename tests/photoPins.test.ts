// Customer photo pins (src/lib/photoPins.ts): a "Tap to Mark" pin is a
// zero-size box, numbered in part order, drawn as a small dot centered on the
// spot, and only a clean single tap (never a pan or pinch) drops one.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { PIN_DOT_MAX_PX, PIN_DOT_MIN_PX, PIN_HIT_PX, PIN_TAP_SLOP_PX, PIN_TAP_MAX_MS, isPinBox, isPinTap, pinBox, pinDotPx, pinLabelOffset, pinNumbers, pinTransform } =
  await import('../src/lib/photoPins.ts')
const { customBuildPartEntries } = await import('../src/lib/customBuildParts.ts')

test('a pin is stored as a zero-size box at the tapped spot', () => {
  assert.deepEqual(pinBox('front', { x: 42.5, y: 61.25 }), { view: 'front', x: 42.5, y: 61.25, w: 0, h: 0 })
  // Clamped to the photo.
  assert.deepEqual(pinBox('rear', { x: -3, y: 140 }), { view: 'rear', x: 0, y: 100, w: 0, h: 0 })
})

test('pins are told apart from drawn boxes and outlines', () => {
  assert.equal(isPinBox(pinBox('front', { x: 10, y: 20 })), true)
  assert.equal(isPinBox({ view: 'front', x: 10, y: 20, w: 5, h: 4 }), false)
  assert.equal(isPinBox({ view: 'front', x: 10, y: 20, w: 8, h: 6, points: [{ x: 10, y: 20 }, { x: 18, y: 20 }, { x: 14, y: 26 }] }), false)
  // A degenerate outline (all points in a line) still is an outline, not a pin.
  assert.equal(isPinBox({ view: 'front', x: 10, y: 20, w: 0, h: 0, points: [{ x: 10, y: 20 }, { x: 10, y: 20 }, { x: 10, y: 20 }] }), false)
  // The customer quote RPC returns points: null for boxes without an outline.
  assert.equal(isPinBox({ view: 'front', x: 10, y: 20, w: 0, h: 0, points: null } as any), true)
  assert.equal(isPinBox(null), false)
  assert.equal(isPinBox(undefined), false)
})

test('pins are numbered 1..n in part order, skipping other parts', () => {
  const parts = [
    { id: 'a', box: pinBox('front', { x: 1, y: 1 }) },
    { id: 'b', box: { view: 'front' as const, x: 5, y: 5, w: 10, h: 10 } },
    { id: 'c', box: null },
    { id: 'd', box: pinBox('rear', { x: 50, y: 50 }) },
    { id: 'e' },
    { id: 'f', box: pinBox('front', { x: 70, y: 30 }) },
  ]
  assert.deepEqual([...pinNumbers(parts)], [['a', 1], ['d', 2], ['f', 3]])
  // Removing a pin renumbers the rest, as the customer sees it in the list.
  assert.deepEqual([...pinNumbers(parts.filter((p) => p.id !== 'a'))], [['d', 1], ['f', 2]])
})

test('pin marker is centered on the spot and sized in screen pixels at any zoom', () => {
  assert.equal(pinTransform(1), 'translate(-50%, -50%) scale(1)')
  assert.equal(pinTransform(4), 'translate(-50%, -50%) scale(0.25)')
  assert.equal(pinTransform(0), 'translate(-50%, -50%) scale(1)')
})

test('dot is 6px at fit-to-screen and grows only slightly with zoom', () => {
  assert.equal(PIN_DOT_MIN_PX, 6)
  assert.equal(PIN_DOT_MAX_PX, 10)
  assert.equal(pinDotPx(1), 6)
  assert.equal(pinDotPx(2), 8)
  assert.equal(pinDotPx(3), 10)
  assert.equal(pinDotPx(5), 10)
  // Never below the fit-to-screen size, even for bad zoom values.
  assert.equal(pinDotPx(0), 6)
  assert.equal(pinDotPx(-2), 6)
  // Never shrinks as the customer zooms in.
  let prev = 0
  for (let z = 1; z <= 5; z += 0.25) { assert.ok(pinDotPx(z) >= prev); prev = pinDotPx(z) }
})

test('clickable area is much larger than the dot at every zoom', () => {
  for (const z of [1, 2, 3, 5]) assert.ok(PIN_HIT_PX >= pinDotPx(z) * 2.5, `zoom ${z}`)
})

test('number label sits just beside the dot, never over it', () => {
  // Label's bottom-left corner, in screen px right of and above the spot.
  assert.deepEqual(pinLabelOffset(1), { x: 5, y: 5 })
  assert.deepEqual(pinLabelOffset(3), { x: 7, y: 7 })
  for (const z of [1, 1.5, 2, 3, 5]) {
    const r = pinDotPx(z) / 2
    const o = pinLabelOffset(z)
    // Entirely past the dot's right and top edges, and close to it.
    assert.ok(o.x > r && o.y > r, `zoom ${z}`)
    assert.ok(o.x - r <= 3 && o.y - r <= 3, `zoom ${z}`)
  }
})

test('a short, still, single-finger tap drops a pin', () => {
  const start = { x: 100, y: 100 }
  assert.equal(isPinTap({ start, end: { x: 103, y: 104 }, durationMs: 120, multiTouch: false }), true)
  assert.equal(isPinTap({ start, end: { x: 100 + PIN_TAP_SLOP_PX, y: 100 }, durationMs: 120, multiTouch: false }), true)
})

test('a pan, a pinch or a long press never drops a pin', () => {
  const start = { x: 100, y: 100 }
  // Pan: moved past the slop.
  assert.equal(isPinTap({ start, end: { x: 100 + PIN_TAP_SLOP_PX + 1, y: 100 }, durationMs: 120, multiTouch: false }), false)
  assert.equal(isPinTap({ start, end: { x: 160, y: 40 }, durationMs: 300, multiTouch: false }), false)
  // Pinch: a second finger joined, even if this finger ends where it started.
  assert.equal(isPinTap({ start, end: start, durationMs: 200, multiTouch: true }), false)
  // Press and hold.
  assert.equal(isPinTap({ start, end: start, durationMs: PIN_TAP_MAX_MS + 1, multiTouch: false }), false)
})

test('submitted part entries carry the pin box unchanged next to boxes and outlines', () => {
  const outline = { view: 'rear' as const, x: 10, y: 10, w: 10, h: 10, points: [{ x: 10, y: 10 }, { x: 20, y: 10 }, { x: 15, y: 20 }] }
  const entries = customBuildPartEntries([
    { id: 'p1', name: 'Grille badge', type: 'send', notes: '  Gloss black  ', reference_image_path: null, box: pinBox('front', { x: 48, y: 52 }) },
    { id: 'b1', name: 'Hood', type: 'new', notes: '', reference_image_path: 'shop/ref/ref.jpg', box: { view: 'front', x: 20, y: 10, w: 40, h: 20 } },
    { id: 'o1', name: 'Tailgate', type: 'send', notes: '', reference_image_path: null, box: outline },
  ])
  assert.deepEqual(entries[0], {
    id: 'p1', name: 'Grille badge', type: 'send', price: 0, priced: false, highlight_color: 'green',
    notes: 'Gloss black', reference_image_path: null, box: { view: 'front', x: 48, y: 52, w: 0, h: 0 },
  })
  assert.equal(isPinBox(entries[0].box), true)
  assert.equal(isPinBox(entries[1].box), false)
  assert.deepEqual(entries[2].box, outline)
  assert.deepEqual([...pinNumbers(entries)], [['p1', 1]])
})
