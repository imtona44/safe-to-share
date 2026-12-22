export type Box = { left: number; top: number; right: number; bottom: number }

/**
 * True if an area of RGBA pixels is one solid color, meaning any text there
 * can't be seen: it's under a box, the same color as the page, or off the page.
 */
export function isFlat(pixels: Uint8ClampedArray, width: number, box: Box): boolean {
  const height = pixels.length / 4 / width
  const left = Math.max(0, Math.floor(box.left))
  const top = Math.max(0, Math.floor(box.top))
  const right = Math.min(width, Math.ceil(box.right))
  const bottom = Math.min(height, Math.ceil(box.bottom))
  if (left >= right || top >= bottom) return true

  const first = (top * width + left) * 4
  for (let y = top; y < bottom; y++) {
    for (let x = left; x < right; x++) {
      const i = (y * width + x) * 4
      for (let c = 0; c < 3; c++) {
        // Allows for the slight noise of a compressed image.
        if (Math.abs(pixels[i + c] - pixels[first + c]) > 10) return false
      }
    }
  }
  return true
}
