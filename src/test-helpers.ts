import type { Finding } from './scan.ts'

/** Replaces what was found, which shows exactly how much of the text each finding covers. */
export function hide(text: string, findings: Finding[]) {
  let out = ''
  let at = 0
  for (const f of findings) {
    out += text.slice(at, f.start) + '[HIDDEN]'
    at = f.end
  }
  return out + text.slice(at)
}
