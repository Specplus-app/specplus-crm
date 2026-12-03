// Customer photo tracing dots (src/lib/tracingDots.ts): markers stay a fixed
// on-screen size at every zoom, and the close-outline target is measured in
// screen pixels rather than photo percentages.
import { test } from 'node:test'
import assert from 'node:assert/strict'

const { TRACE_CLOSE_HIT_RADIUS_PX, TRACE_FIRST_DOT_PX, isOnFirstPoint, traceDotTransform } =
  await import('../src/lib/tracingDots.ts')

test('dot transform centers on the point and cancels the zoom', () => {
  assert.equal(traceDotTransform(1), 'translate(-50%, -50%) scale(1)')
  assert.equal(traceDotTransform(2), 'translate(-50%, -50%) scale(0.5)')
  assert.equal(traceDotTransform(5), 'translate(-50%, -50%) scale(0.2)')
})

test('dot transform tolerates a bad zoom value', () => {
  assert.equal(traceDotTransform(0), 'translate(-50%, -50%) scale(1)')
  assert.equal(traceDotTransform(-3), 'translate(-50%, -50%) scale(1)')
})

test('first-point hit uses screen pixels on the displayed overlay', () => {
  const first = { x: 50, y: 50 }
  // 400x300 overlay at zoom 1: 1% x = 4px. 3% away = 12px -> hit; 5% = 20px -> miss.
  assert.equal(isOnFirstPoint({ x: 53, y: 50 }, first, 400, 300), true)
  assert.equal(isOnFirstPoint({ x: 55, y: 50 }, first, 400, 300), false)
  // Same photo at zoom 5 (2000x1500 on screen): 1% = 20px, so 0.5% away is a hit, 1% is not.
  assert.equal(isOnFirstPoint({ x: 50.5, y: 50 }, first, 2000, 1500), true)
  assert.equal(isOnFirstPoint({ x: 51, y: 50 }, first, 2000, 1500), false)
})

test('a closely spaced point at max zoom is placed, not treated as closing the shape', () => {
  // Old rule closed anything within 4% of the photo (80px on screen at 2000px wide).
  const first = { x: 40, y: 40 }
  assert.equal(isOnFirstPoint({ x: 43, y: 41 }, first, 2000, 1500), false)
})

test('close target is much larger than the visible dot', () => {
  assert.ok(TRACE_CLOSE_HIT_RADIUS_PX * 2 >= TRACE_FIRST_DOT_PX * 2.5)
  // 15px below the first point on a 300px-tall overlay is inside the target; 20px is outside.
  assert.equal(isOnFirstPoint({ x: 50, y: 50 + (15 / 300) * 100 }, { x: 50, y: 50 }, 400, 300), true)
  assert.equal(isOnFirstPoint({ x: 50, y: 50 + (20 / 300) * 100 }, { x: 50, y: 50 }, 400, 300), false)
})
