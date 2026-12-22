import type { Finding } from './scan.ts'

export type ImageReport = { text: string; findings: Finding[] }

type Kind = 'jpeg' | 'png' | 'webp' | 'heif' | 'gif' | 'bmp' | 'tiff'
type Details = { list: [label: string, value: string][] }

const latin1 = (bytes: Uint8Array) => new TextDecoder('latin1').decode(bytes)
const utf8 = (bytes: Uint8Array) => new TextDecoder().decode(bytes)

export function imageKind(bytes: Uint8Array): Kind | null {
  const head = latin1(bytes.subarray(0, 12))
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpeg'
  if (bytes[0] === 0x89 && head.startsWith('PNG\r\n', 1)) return 'png'
  if (head.startsWith('RIFF') && head.endsWith('WEBP')) return 'webp'
  if (/^GIF8[79]a/.test(head)) return 'gif'
  // Its size is in the header, as text could start with BM too.
  if (head.startsWith('BM') && bytes.length > 26 && new DataView(bytes.buffer, bytes.byteOffset).getUint32(2, true) === bytes.length) return 'bmp'
  if (/^(?:II\*\0|MM\0\*)/.test(head)) return 'tiff'
  if (/^ftyp(?:hei|hev|mif1|msf1|avi[fs])/.test(head.slice(4))) return 'heif'
  return null
}

export async function scanImage(bytes: Uint8Array): Promise<ImageReport> {
  const details: Details = { list: [] }
  const kind = imageKind(bytes)
  if (kind === 'jpeg') readJpeg(bytes, details)
  else if (kind === 'png') await readPng(bytes, details)
  else if (kind === 'webp') readWebp(bytes, details)
  else if (kind === 'gif') readGif(bytes, details)
  else if (kind === 'tiff') readExif(bytes, details)
  else if (kind === 'heif') readHeif(bytes, details) // a BMP has no room for details

  let text = ''
  const findings: Finding[] = []
  for (const [label, value] of details.list) {
    if (isOnlySoftware(label, value)) continue
    findings.push({ start: text.length, end: text.length + value.length, label, confidence: 'high' })
    text += value + '\n'
  }
  return { text, findings }
}

function concat(parts: Uint8Array[]) {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/** The name of the program that made a picture isn't private, unless it holds a folder or an address. */
const isOnlySoftware = (label: string, value: string) =>
  (label === 'Software' || /^(?:Text note|Comment)$/.test(label) && /^(?:Software: |(?:Comment: )?Created with )/i.test(value)) && !/[@\\]|\/(?:home|users)\//i.test(value)

/** Cropped screenshots and motion photos can leave data past the end of the picture. */
function readTrailer(bytes: Uint8Array, details: Details) {
  if (!bytes.some((b) => b !== 0)) return
  const size = bytes.length < 1024 ? `${bytes.length} bytes` : `${Math.round(bytes.length / 1024).toLocaleString()} KB`
  details.list.push(['Extra data after the picture', `${size}, possibly a cropped-out area or a video clip`])
}

function readJpeg(bytes: Uint8Array, details: Details) {
  let at = 2
  while (at < bytes.length) {
    if (bytes[at] !== 0xff) throw new Error('Damaged JPEG')
    while (bytes[at + 1] === 0xff) at++
    const marker = bytes[at + 1]
    if (marker === 0xd9) return readTrailer(bytes.subarray(at + 2), details)
    const end = at + 2 + ((bytes[at + 2] << 8) | bytes[at + 3])
    if (!(end > at + 3 && end <= bytes.length)) throw new Error('Damaged JPEG')
    const data = bytes.subarray(at + 4, end)
    const name = latin1(data.subarray(0, 40))
    at = end

    if (marker === 0xda) {
      // Compressed pixels follow, up to the next marker that isn't part of them.
      while (at < bytes.length && !(bytes[at] === 0xff && bytes[at + 1] !== 0 && !(bytes[at + 1] >= 0xd0 && bytes[at + 1] <= 0xd7))) at++
    } else if (marker === 0xe1 && name.startsWith('Exif\0')) readExif(data.subarray(6), details)
    else if (marker === 0xe1 && name.startsWith('http://ns.adobe.com/xap/1.0/\0')) readXmp(utf8(data.subarray(29)), details)
    else if (marker === 0xed) readIptc(data, details)
    else if (marker === 0xfe) details.list.push(['Comment', utf8(data)])
  }
  throw new Error('Damaged JPEG')
}

async function readPng(bytes: Uint8Array, details: Details) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  let at = 8
  while (at < bytes.length) {
    const end = at + 12 + view.getUint32(at)
    if (end > bytes.length) throw new Error('Damaged PNG')
    const type = latin1(bytes.subarray(at + 4, at + 8))
    const data = bytes.subarray(at + 8, end - 4)
    if (type === 'eXIf') readExif(data, details)
    else if (/^(?:tEXt|zTXt|iTXt)$/.test(type)) await readPngText(type, data, details)
    at = end
    if (type === 'IEND') return readTrailer(bytes.subarray(at), details)
  }
  throw new Error('Damaged PNG')
}

async function readPngText(type: string, data: Uint8Array, details: Details) {
  const zero = data.indexOf(0)
  const key = latin1(data.subarray(0, zero))
  let value = data.subarray(zero + 1)
  let compressed = type === 'zTXt'
  if (compressed) value = value.subarray(1)
  if (type === 'iTXt') {
    compressed = value[0] === 1
    value = value.subarray(value.indexOf(0, 2) + 1) // language
    value = value.subarray(value.indexOf(0) + 1) // translated key
  }
  let text: string
  try {
    text = type === 'iTXt' ? utf8(compressed ? await inflate(value) : value) : latin1(compressed ? await inflate(value) : value)
  } catch {
    text = '(unreadable)'
  }
  if (key === 'XML:com.adobe.xmp') readXmp(text, details)
  else if (text.trim()) details.list.push(['Text note', `${key}: ${text.trim()}`])
}

const MAX_NOTE = 1024 * 1024

async function inflate(bytes: Uint8Array) {
  const reader = new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('deflate')).getReader()
  const parts: Uint8Array[] = []
  // Capped, because a tiny note can expand to gigabytes.
  for (let size = 0; size < MAX_NOTE; size += parts.at(-1)!.length) {
    const { done, value } = await reader.read()
    if (done) return concat(parts)
    parts.push(value)
  }
  await reader.cancel()
  return concat(parts)
}

function readWebp(bytes: Uint8Array, details: Details) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  const riffEnd = 8 + view.getUint32(4, true)
  if (riffEnd > bytes.length) throw new Error('Damaged WebP')
  for (let at = 12; at + 8 <= riffEnd; ) {
    const size = view.getUint32(at + 4, true)
    const type = latin1(bytes.subarray(at, at + 4))
    const data = bytes.subarray(at + 8, at + 8 + size)
    if (type === 'EXIF') readExif(latin1(data.subarray(0, 6)) === 'Exif\0\0' ? data.subarray(6) : data, details)
    else if (type === 'XMP ') readXmp(utf8(data), details)
    at += 8 + size + (size % 2)
  }
  readTrailer(bytes.subarray(riffEnd), details)
}

function readGif(bytes: Uint8Array, details: Details) {
  // Comments start with these two bytes. Requiring plain text avoids matching pixels.
  for (const m of latin1(bytes).matchAll(/!\xfe([\x04-\xff])([\x20-\x7e]{4,255})\0/g)) {
    if (m[2].length === m[1].charCodeAt(0)) details.list.push(['Comment', m[2]])
  }
}

/** HEIC and AVIF: looks for the details directly instead of reading the whole format. */
function readHeif(bytes: Uint8Array, details: Details) {
  const raw = latin1(bytes)
  const exif = /Exif\0\0(?=II\*\0|MM\0\*)/.exec(raw)
  if (exif) readExif(bytes.subarray(exif.index + 6), details)
  const from = raw.indexOf('<x:xmpmeta')
  const to = raw.indexOf('</x:xmpmeta>', from)
  if (from >= 0 && to > from) readXmp(utf8(bytes.subarray(from, to)), details)
}

function readXmp(xml: string, details: Details) {
  const values = [...xml.matchAll(/>([^<>]+)<|(?<!xmlns:?[\w-]{0,40})="([^"]*)"/g)]
    .map((m) => (m[1] ?? m[2]).trim())
    .filter((value) => value && !/^(?:https?:|x-default$|W5M0)/.test(value))
  if (values.length) details.list.push(['Editing details', [...new Set(values)].join(', ')])
}

/** Captions and credits added by photo and news software. */
function readIptc(data: Uint8Array, details: Details) {
  const labels: Record<number, string> = { 80: 'Author', 90: 'City', 101: 'Country', 105: 'Headline', 116: 'Copyright', 120: 'Caption' }
  for (let at = 0; at + 5 <= data.length; at++) {
    const label = labels[data[at + 2]]
    if (data[at] !== 0x1c || data[at + 1] !== 2 || !label) continue
    const end = at + 5 + ((data[at + 3] << 8) | data[at + 4])
    const value = utf8(data.subarray(at + 5, end)).trim()
    if (end <= data.length && value) details.list.push([label, value])
  }
}

type Field = { type: number; count: number; bytes: Uint8Array }
const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]

function readExif(tiff: Uint8Array, details: Details) {
  const { list } = details
  try {
    const view = new DataView(tiff.buffer, tiff.byteOffset, tiff.length)
    const little = tiff[0] === 0x49

    const directory = (at: number) => {
      const fields = new Map<number, Field>()
      const count = view.getUint16(at, little)
      for (let i = 0; i < count; i++) {
        const entry = at + 2 + i * 12
        const type = view.getUint16(entry + 2, little)
        const items = view.getUint32(entry + 4, little)
        const size = (SIZES[type] ?? 0) * items
        const from = size > 4 ? view.getUint32(entry + 8, little) : entry + 8
        // One broken field shouldn't hide the others.
        if (size && from + size <= tiff.length) {
          fields.set(view.getUint16(entry, little), { type, count: items, bytes: tiff.subarray(from, from + size) })
        }
      }
      return { fields, next: view.getUint32(at + 2 + count * 12, little) }
    }
    const number = (field: Field | undefined, i = 0) => {
      if (!field || i >= field.count) return NaN
      const v = new DataView(field.bytes.buffer, field.bytes.byteOffset, field.bytes.length)
      if (field.type === 3) return v.getUint16(i * 2, little)
      if (field.type === 4) return v.getUint32(i * 4, little)
      if (field.type === 5) return v.getUint32(i * 8, little) / v.getUint32(i * 8 + 4, little)
      return NaN
    }
    const string = (field: Field | undefined) => (field ? utf8(field.bytes).split('\0')[0].trim() : '')
    const wide = (field: Field | undefined, encoding = 'utf-16le') =>
      field ? new TextDecoder(encoding).decode(field.bytes).split('\0')[0].trim() : ''
    const add = (label: string, value: string) => {
      if (value && !list.some((d) => d[0] === label && d[1] === value)) list.push([label, value])
    }

    const { fields: main, next } = directory(view.getUint32(4, little))
    const make = string(main.get(0x010f))
    const model = string(main.get(0x0110))
    add('Camera or phone', model.startsWith(make) ? model : `${make} ${model}`.trim())
    add('Author', string(main.get(0x013b)))
    add('Author', wide(main.get(0x9c9d)))
    add('Copyright', string(main.get(0x8298)))
    add('Description', string(main.get(0x010e)))
    for (const tag of [0x9c9b, 0x9c9c, 0x9c9e, 0x9c9f]) add('Description', wide(main.get(tag)))
    add('Software', string(main.get(0x0131)))

    const more = number(main.get(0x8769))
    const photo = more ? directory(more).fields : new Map<number, Field>()
    add('Date taken', string(photo.get(0x9003)) || string(main.get(0x0132)))
    add('Owner', string(photo.get(0xa430)))
    add('Serial number', string(photo.get(0xa431)))
    add('Serial number', string(photo.get(0xa435)))
    const note = photo.get(0x9286)
    if (note) {
      const text = { ...note, bytes: note.bytes.subarray(8) }
      const isWide = latin1(note.bytes.subarray(0, 7)) === 'UNICODE'
      add('Comment', isWide ? wide(text, little ? 'utf-16le' : 'utf-16be') : string(text))
    }

    const place = number(main.get(0x8825))
    if (place) {
      const { fields: gps } = directory(place)
      const degrees = (tag: number, negative: string) => {
        const [d, m, s] = [0, 1, 2].map((i) => number(gps.get(tag), i))
        const value = d + (m || 0) / 60 + (s || 0) / 3600
        return string(gps.get(tag - 1)) === negative ? -value : value
      }
      const [lat, lon] = [degrees(2, 'S'), degrees(4, 'W')]
      if (Number.isFinite(lat) && Number.isFinite(lon)) add('Location', `${lat.toFixed(5)}, ${lon.toFixed(5)}`)
    }

    if (next && directory(next).fields.has(0x0201)) {
      add('Small preview picture', 'May still show the photo as it was before cropping or editing')
    }
  } catch {
    list.push(['Photo details', 'Present, but damaged and only partly readable'])
  }
}
