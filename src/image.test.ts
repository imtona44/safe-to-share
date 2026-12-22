import assert from 'node:assert/strict'
import { test } from 'node:test'
import { deflateSync } from 'node:zlib'
import { imageKind, scanImage } from './image.ts'

const ascii = (s: string) => new TextEncoder().encode(s)
const join = (...parts: (Uint8Array | number[])[]) => new Uint8Array(parts.flatMap((p) => [...p]))
const u16 = (n: number) => [n & 255, n >> 8]
const u32 = (n: number) => [...u16(n & 0xffff), ...u16(n >>> 16)]
const be32 = (n: number) => u32(n).reverse()

/** Little-endian EXIF: camera, orientation, and 14°35'58.2"N 120°59'3.12"W. */
function exif(orientation = 6) {
  const entry = (tag: number, type: number, count: number, value: number[]) => [...u16(tag), ...u16(type), ...u32(count), ...value]
  const gpsAt = 8 + 2 + 3 * 12 + 4
  const dataAt = gpsAt + 2 + 4 * 12 + 4
  const rationals = (list: [number, number][]) => list.flatMap(([a, b]) => [...u32(a), ...u32(b)])
  return join(
    ascii('II*\0'), u32(8), u16(3),
    entry(0x0110, 2, 9, u32(dataAt + 48)),
    entry(0x0112, 3, 1, u32(orientation)),
    entry(0x8825, 4, 1, u32(gpsAt)),
    u32(0), u16(4),
    entry(1, 2, 2, [...ascii('N\0'), 0, 0]),
    entry(2, 5, 3, u32(dataAt)),
    entry(3, 2, 2, [...ascii('W\0'), 0, 0]),
    entry(4, 5, 3, u32(dataAt + 24)),
    u32(0),
    rationals([[14, 1], [35, 1], [582, 10], [120, 1], [59, 1], [312, 100]]),
    ascii('Phone 12\0'),
  )
}

const segment = (marker: number, data: Uint8Array) => join([0xff, marker, (data.length + 2) >> 8, (data.length + 2) & 255], data)
const jfif = segment(0xe0, ascii('JFIF\0\x01\x01\0\0\x01\0\x01\0\0'))
const icc = segment(0xe2, ascii('ICC_PROFILE\0\x01\x01color'))
// Entropy data with a stuffed FF and a restart marker, then a second scan.
const scans = join(segment(0xda, ascii('a')), [1, 0xff, 0, 2, 0xff, 0xd0, 3], segment(0xc4, ascii('b')), segment(0xda, ascii('c')), [4], [0xff, 0xd9])
const jpeg = (...extra: Uint8Array[]) => join([0xff, 0xd8], jfif, ...extra, icc, scans)

const chunk = (type: string, data: Uint8Array) => join(be32(data.length), ascii(type), data, [0, 0, 0, 0])
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const body = [chunk('IHDR', ascii('header')), chunk('sRGB', ascii('\0')), chunk('IDAT', ascii('pixels'))]
const end = chunk('IEND', ascii(''))

const listed = async (bytes: Uint8Array) => {
  const { text, findings } = await scanImage(bytes)
  return Object.fromEntries(findings.map((f) => [f.label, text.slice(f.start, f.end)]))
}

test('finds location and camera in a JPEG', async () => {
  const found = await listed(jpeg(segment(0xe1, join(ascii('Exif\0\0'), exif()))))
  assert.deepEqual(found, { 'Camera or phone': 'Phone 12', Location: '14.59950, -120.98420' })
})

test('finds JPEG comments, XMP and data after the picture', async () => {
  const xmp = segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><dc:creator>Ana Reyes</dc:creator></x:xmpmeta>'))
  const found = await listed(join(jpeg(xmp, segment(0xfe, ascii('call me'))), ascii('extra')))
  assert.equal(found.Comment, 'call me')
  assert.match(found['Editing details'], /Ana Reyes/)
  assert.match(found['Extra data after the picture'], /5 bytes/)
})

test('finds PNG notes, plain and compressed', async () => {
  const dirty = join(
    PNG, ...body,
    chunk('tEXt', ascii('Author\0Ana')),
    chunk('zTXt', join(ascii('Prompt\0\0'), deflateSync('a secret plan'))),
    chunk('iTXt', ascii('Comment\0\0\0en\0\0hello')),
    end, ascii('cropped pixels'),
  )
  const { text, findings } = await scanImage(dirty)
  const values = findings.map((f) => text.slice(f.start, f.end))
  assert.deepEqual(values.slice(0, 3), ['Author: Ana', 'Prompt: a secret plan', 'Comment: hello'])
  assert.equal(findings.at(-1)!.label, 'Extra data after the picture')
})

test('finds WebP details', async () => {
  const part = (type: string, data: Uint8Array) => join(ascii(type), u32(data.length), data, data.length % 2 ? [0] : [])
  const riff = (...parts: Uint8Array[]) => { const all = join(ascii('WEBP'), ...parts); return join(ascii('RIFF'), u32(all.length), all) }
  const flags = (n: number) => part('VP8X', new Uint8Array([n, 0, 0, 0, 1, 0, 0, 1, 0, 0]))
  const pixels = part('VP8L', ascii('odd'))
  assert.equal((await listed(riff(flags(0x0c), pixels, part('EXIF', exif())))).Location, '14.59950, -120.98420')
  assert.deepEqual(await listed(riff(flags(0x04), pixels, part('XMP ', ascii('<a>Ana</a>')))), { 'Editing details': 'Ana' })
  assert.deepEqual(await listed(riff(flags(0), pixels)), {})
})

test('checks HEIC photos', async () => {
  const heic = join([0, 0, 0, 24], ascii('ftypheic'), new Uint8Array(12), ascii('Exif\0\0'), exif())
  assert.equal((await listed(heic)).Location, '14.59950, -120.98420')
})

test('recognizes images by content', () => {
  assert.equal(imageKind(jpeg()), 'jpeg')
  assert.equal(imageKind(ascii('hello, this is text')), null)
})

test('damaged files fail or finish, and never hang', async () => {
  const whole = jpeg(segment(0xe1, join(ascii('Exif\0\0'), exif())))
  for (let n = 4; n < whole.length; n++) await scanImage(whole.slice(0, n)).catch(() => {})
})

test('reads GIF comments and TIFF details', async () => {
  const gif = join(ascii('GIF89a'), [1, 0, 1, 0, 0, 0, 0, 0x21, 0xfe, 7], ascii('call me'), [0, 0x3b])
  assert.deepEqual(await listed(gif), { Comment: 'call me' })
  assert.equal((await listed(exif())).Location, '14.59950, -120.98420')
  assert.equal(imageKind(ascii('BM is how this long sentence of text begins')), null)
})

test('leaves out plain software names, but not ones with a folder or address', async () => {
  const png = (note: string) => join(PNG, ...body, chunk('tEXt', ascii(note)), end)
  assert.deepEqual(await listed(png('Software\0www.inkscape.org')), {})
  assert.deepEqual(await listed(png('Comment\0Created with GIMP')), {})
  assert.deepEqual(await listed(png('Software\0Tool for ana@acme.io')), { 'Text note': 'Software: Tool for ana@acme.io' })
  assert.deepEqual(await listed(png('Comment\0C:\\Users\\ana\\a.svg')), { 'Text note': 'Comment: C:\\Users\\ana\\a.svg' })
})
