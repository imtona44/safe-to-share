import { openZip } from './zip.ts'

export type Unpacked = { path: string; bytes: Uint8Array<ArrayBuffer> }

const MAX_UNPACKED = 200 * 1024 * 1024

/** The files inside a zip, gzip, tar or email, or null for anything else. */
export async function unpack(bytes: Uint8Array<ArrayBuffer>, name: string): Promise<Unpacked[] | null> {
  const zip = openZip(bytes)
  if (zip) {
    const files: Unpacked[] = []
    for (const path of zip.names) if (!path.endsWith('/')) files.push({ path, bytes: await zip.read(path) })
    return files
  }
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const inner = await gunzip(bytes)
    return readTar(inner) ?? [{ path: name.replace(/\.gz$/i, '').replace(/\.tgz$/i, '.tar') || 'file', bytes: inner }]
  }
  return readTar(bytes) ?? (/\.eml$/i.test(name) ? readEmail(bytes) : null)
}

/** Kinds of archive that can't be opened here. */
export function lockedArchive(bytes: Uint8Array) {
  const start = [...bytes.subarray(0, 6)].map((b) => b.toString(16).padStart(2, '0')).join('')
  if (start.startsWith('377abcaf271c')) return '7z'
  if (start.startsWith('526172211a07')) return 'RAR'
  if (start.startsWith('fd377a585a00')) return 'XZ'
  if (start.startsWith('28b52ffd')) return 'Zstandard'
  if (/^425a68[3-9]/.test(start)) return 'BZ2'
  return null
}

async function gunzip(bytes: Uint8Array<ArrayBuffer>) {
  const reader = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip')).getReader()
  const parts: Uint8Array<ArrayBuffer>[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) return new Uint8Array(await new Blob(parts).arrayBuffer())
    if ((size += value.length) > MAX_UNPACKED) {
      await reader.cancel()
      throw new RangeError('Too large when unpacked')
    }
    parts.push(value)
  }
}

function readTar(bytes: Uint8Array<ArrayBuffer>): Unpacked[] | null {
  const text = (from: number, length: number) => new TextDecoder().decode(bytes.subarray(from, from + length)).split('\0')[0]
  if (text(257, 5) !== 'ustar') return null
  const files: Unpacked[] = []
  let longName = ''
  for (let at = 0; at + 512 <= bytes.length && bytes[at]; ) {
    const size = parseInt(text(at + 124, 12).trim() || '0', 8)
    if (!(size >= 0)) throw new Error('Damaged tar')
    const type = text(at + 156, 1)
    const data = bytes.slice(at + 512, at + 512 + size)
    const prefix = text(at + 345, 155)
    if (type === 'L') longName = new TextDecoder().decode(data).split('\0')[0]
    else if (type === 'x') longName = /\d+ path=(.*)\n/.exec(new TextDecoder().decode(data))?.[1] ?? ''
    else {
      const path = longName || (prefix ? `${prefix}/` : '') + text(at, 100)
      if (type === '0' || type === '') files.push({ path, bytes: data })
      longName = ''
    }
    at += 512 + Math.ceil(size / 512) * 512
  }
  return files
}

/** Splits an email into its headers, message and attachments, and decodes each one. */
function readEmail(bytes: Uint8Array<ArrayBuffer>): Unpacked[] {
  const files: Unpacked[] = []
  const encode = (binary: string) => Uint8Array.from(binary, (c) => c.charCodeAt(0))
  const split = (raw: string, isTop: boolean) => {
    const gap = /\r?\n\r?\n/.exec(raw)
    const headers = (gap ? raw.slice(0, gap.index) : raw).replace(/\r?\n[ \t]+/g, ' ')
    const body = gap ? raw.slice(gap.index + gap[0].length) : ''
    const header = (name: string) => new RegExp(`^${name}:[ \\t]*(.*)$`, 'im').exec(headers)?.[1].trim() ?? ''
    if (isTop) files.push({ path: 'headers.txt', bytes: encode(headers) })

    const type = header('Content-Type')
    const boundary = /boundary="?([^";]+)"?/i.exec(type)?.[1]
    if (boundary) {
      for (const part of `\n${body}`.split(`\n--${boundary}`).slice(1)) if (!part.startsWith('--')) split(part.replace(/^[ \t]*\r?\n/, ''), false)
      return
    }
    const encoding = header('Content-Transfer-Encoding').toLowerCase()
    let content = body
    if (encoding === 'base64') content = atob(body.replace(/[^A-Za-z0-9+/]/g, ''))
    else if (encoding === 'quoted-printable') {
      content = body.replace(/=\r?\n/g, '').replace(/=([\dA-F]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    }
    const given = /name="?([^";]+)"?/i.exec(`${header('Content-Disposition')};${type}`)?.[1]
    const fallback = `message ${files.length}.${/html/i.test(type) ? 'html' : 'txt'}`
    files.push({ path: given?.replace(/[\\/]/g, '_') ?? fallback, bytes: encode(content) })
  }
  split(new TextDecoder('latin1').decode(bytes), true)
  return files
}
