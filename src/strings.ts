import type { Rule } from './scan.ts'

const CHUNK = 4 * 1024 * 1024
const OVERLAP = 4096
const MAX_TEXT = 20 * 1024 * 1024

/** Phone videos store where they were filmed like this: +14.5995+120.9842/ */
export const LOCATION_RULE: Rule = { label: 'Location', re: /(?<![\w.])[+-]\d{2}\.\d{3,8}[+-]\d{3}\.\d{3,8}(?=[+-/]|$)/dgm }

/**
 * Collects the readable text inside any file, a piece at a time so size doesn't
 * matter. Covers plain text and the two-byte text that Windows programs use.
 */
export async function readableText(file: Blob, progress: (percent: number) => void, isStopped: () => boolean) {
  let text = ''
  let complete = true
  for (let at = 0; at < file.size; at += CHUNK) {
    if (isStopped() || text.length > MAX_TEXT) {
      complete = false
      break
    }
    progress(Math.floor((at / file.size) * 100))
    // Pieces overlap, so text across the edge is still whole in one of them.
    const bytes = new Uint8Array(await file.slice(at, at + CHUNK + OVERLAP).arrayBuffer())
    const raw = new TextDecoder('latin1').decode(bytes)
    for (const m of raw.matchAll(/[\t\x20-\x7e]{6,}|(?:[\t\x20-\x7e]\0){6,}/g)) {
      if (m.index >= CHUNK) break // the next piece starts with it
      text += (m[0][1] === '\0' ? m[0].replaceAll('\0', '') : m[0]) + '\n'
    }
  }
  return { text, complete }
}
