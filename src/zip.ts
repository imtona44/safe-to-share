const MAX_UNPACKED = 200 * 1024 * 1024

type Entry = { locked: boolean; method: number; size: number; at: number }

export type Zip = { names: string[]; read: (name: string) => Promise<Uint8Array<ArrayBuffer>> }

/** Opens a zip file, or returns null if it isn't one. Fails if it's cut off or damaged. */
export function openZip(bytes: Uint8Array<ArrayBuffer>): Zip | null {
  if (bytes[0] !== 0x50 || bytes[1] !== 0x4b || !((bytes[2] === 3 && bytes[3] === 4) || (bytes[2] === 5 && bytes[3] === 6))) return null
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length)
  // The list of files is at the end, before a comment of up to 64 KB.
  let end = bytes.length - 22
  while (end >= 0 && view.getUint32(end, true) !== 0x06054b50) {
    if (end < bytes.length - 22 - 0xffff) throw new Error('Damaged zip')
    end--
  }
  if (end < 0) throw new Error('Damaged zip')

  const entries = new Map<string, Entry>()
  let at = view.getUint32(end + 16, true)
  for (let i = view.getUint16(end + 10, true); i > 0; i--) {
    if (view.getUint32(at, true) !== 0x02014b50) throw new Error('Damaged zip')
    const nameEnd = at + 46 + view.getUint16(at + 28, true)
    entries.set(new TextDecoder().decode(bytes.subarray(at + 46, nameEnd)), {
      locked: (view.getUint16(at + 8, true) & 1) === 1,
      method: view.getUint16(at + 10, true),
      size: view.getUint32(at + 20, true),
      at: view.getUint32(at + 42, true),
    })
    at = nameEnd + view.getUint16(at + 30, true) + view.getUint16(at + 32, true)
  }

  let budget = MAX_UNPACKED
  const read = async (name: string) => {
    const entry = entries.get(name)
    if (!entry) throw new Error(`${name} is missing`)
    if (entry.locked) throw Object.assign(new Error('Needs a password'), { name: 'PasswordException' })
    const start = entry.at + 30 + view.getUint16(entry.at + 26, true) + view.getUint16(entry.at + 28, true)
    const packed = bytes.subarray(start, start + entry.size)
    if (entry.method === 0) return packed
    if (entry.method !== 8) throw new Error('Unknown compression')
    const reader = new Blob([packed]).stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader()
    const parts: Uint8Array<ArrayBuffer>[] = []
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return new Uint8Array(await new Blob(parts).arrayBuffer())
      // A tiny file can be made to unpack to gigabytes.
      if ((budget -= value.length) < 0) {
        await reader.cancel()
        throw new RangeError('Too large when unpacked')
      }
      parts.push(value)
    }
  }
  return { names: [...entries.keys()], read }
}
