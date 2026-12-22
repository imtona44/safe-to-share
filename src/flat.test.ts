import assert from 'node:assert/strict'
import { test } from 'node:test'
import { isFlat } from './flat.ts'

// 10x10 white page with a black pixel at (5, 5).
const page = new Uint8ClampedArray(400).fill(255)
page.fill(0, (5 * 10 + 5) * 4, (5 * 10 + 5) * 4 + 3)

test('an area with ink is not flat', () => {
  assert.equal(isFlat(page, 10, { left: 3, top: 3, right: 8, bottom: 8 }), false)
})

test('a solid area is flat', () => {
  assert.equal(isFlat(page, 10, { left: 0, top: 0, right: 4, bottom: 4 }), true)
})

test('an area off the page is flat', () => {
  assert.equal(isFlat(page, 10, { left: 20, top: 0, right: 30, bottom: 5 }), true)
})
