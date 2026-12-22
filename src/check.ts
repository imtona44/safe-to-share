import { lockedArchive, unpack, type Unpacked } from './archive.ts'
import { imageKind, scanImage } from './image.ts'
import { readPicture } from './ocr.ts'
import { isOffice, scanOffice } from './office.ts'
import { LOCATION_RULE, readableText } from './strings.ts'
import { openZip } from './zip.ts'
import { isPdf, scanPdf, type PdfReport } from './pdf.ts'
import { decodeText, privateWords, rulesFor, scan, scanPicture, type Finding } from './scan.ts'

const MAX_BYTES = 10 * 1024 * 1024
const MAX_MEDIA_BYTES = 50 * 1024 * 1024

/** Finds the person's own words, from the box on the page. */
let extraRules = privateWords('')
export const setPrivateWords = (list: string) => void (extraRules = privateWords(list))

export const count = (n: number, noun: string) => `${n.toLocaleString()} ${noun}${n === 1 ? '' : 's'}`

export type Report = {
  text: string
  findings: Finding[]
  where: (finding: Finding, index: number) => string
  notes: string[]
  /** What to say when there are no findings. */
  nothing?: string
}

/** The line each finding is on. Findings must be in order. */
function linesOf(text: string, findings: Finding[]) {
  let line = 1
  let at = 0
  return findings.map(({ start }) => {
    for (let i = text.indexOf('\n', at); i >= 0 && i < start; i = text.indexOf('\n', i + 1)) line++
    at = start
    return `on line ${line.toLocaleString()}`
  })
}

function placeOf({ start }: Finding, places: PdfReport['places']) {
  // A spreadsheet can have a place for each of its many rows, so halve the search each time.
  let low = 0
  let high = places.length - 1
  while (low < high) {
    const middle = Math.ceil((low + high) / 2)
    if (places[middle].start <= start) low = middle
    else high = middle - 1
  }
  return places[low].name
}

function pdfNotes({ findings, scannedPages, pagesWithoutText, unreadableFonts, pages, pagesChecked }: PdfReport) {
  const notes = pagesChecked < pages ? [`Stopped early: only ${pagesChecked.toLocaleString()} of ${count(pages, 'page')} checked.`] : []
  if (findings.some((f) => f.label === 'Hidden text')) {
    notes.push("Hidden text can't be seen on the page, but anyone can still copy it out.")
  }
  if (scannedPages) {
    notes.push(`${count(scannedPages, 'page')} had to be read as a picture. That can miss things or get letters wrong, so look the PDF over too.`)
  }
  if (pagesWithoutText) notes.push(`No words could be read on ${count(pagesWithoutText, 'page')}, so look there yourself.`)
  if (unreadableFonts) notes.push("Some text uses a font this tool can't read, so it wasn't fully checked.")
  return notes
}

/** Everything in a picture as one text: hidden details first, then the words that can be seen. */
async function checkPicture(bytes: Uint8Array<ArrayBuffer>) {
  const hidden = await scanImage(bytes)
  // Fails for formats this browser can't show, such as HEIC in most of them.
  const picture = await createImageBitmap(new Blob([bytes])).catch(() => null)
  const words = picture && (await readPicture(picture))
  picture?.close()
  const from = hidden.text.length
  const visible = scanPicture(words ?? '', extraRules).map((f) => ({ ...f, start: f.start + from, end: f.end + from }))
  return { text: hidden.text + (words ?? ''), findings: [...hidden.findings, ...visible], from, wasRead: words !== null }
}

const isOldOffice = (bytes: Uint8Array) => bytes[0] === 0xd0 && bytes[1] === 0xcf && bytes[2] === 0x11 && bytes[3] === 0xe0

/** An Office file with a password is wrapped in the older Office format. */
function checkLockedOffice(bytes: Uint8Array, name: string) {
  if (!isOldOffice(bytes)) return
  if (new TextDecoder('latin1').decode(bytes).includes([...'EncryptedPackage'].join('\0'))) {
    throw new Problem('locked with a password', `${name} needs a password to open. Save a copy without one, then try again.`)
  }
}

/** A file that can't be checked, and why. */
export class Problem extends Error {
  reason: string
  constructor(reason: string, message: string) {
    super(message)
    this.reason = reason
  }
}

type Checked = {
  report: Report
  /** True if only the readable text inside it could be checked. */
  partly?: boolean
  /** The files inside, if it's an archive. They still have to be checked. */
  inside?: Unpacked[]
}

/** Checks one file. */
export async function check(
  file: File,
  progress: (message: string, canStop?: boolean) => void,
  isStopped: () => boolean,
): Promise<Checked> {
  const { name } = file
  const isLarge = file.size > MAX_MEDIA_BYTES
  let bytes: Uint8Array<ArrayBuffer>
  try {
    bytes = new Uint8Array(await (isLarge ? file.slice(0, 2048) : file).arrayBuffer())
  } catch {
    throw new Problem('unreadable', `${name} couldn't be opened.`)
  }
  /** For files with no other way in: checks whatever readable text is inside. */
  const checkReadableText = async (why: string): Promise<Checked> => {
    const { text, complete } = await readableText(file, (percent) => progress(`Reading ${name}… ${percent}%`, true), isStopped)
    // Random bytes often look like a tiny email address, such as B@x.oa.
    const findings = scan(text, [...rulesFor(''), LOCATION_RULE, ...extraRules]).filter(
      (f) => f.label !== 'Email address' || /^[^@]{3,}@[^.]{3,}/.test(text.slice(f.start, f.end)),
    )
    const notes = [why, ...(complete ? [] : ['Only the first part of it was checked.'])]
    const nothing = 'No known patterns were found in the parts that could be read. That is not proof the file is safe.'
    return { report: { text, findings, where: () => 'in readable text inside the file', notes, nothing }, partly: true }
  }
  const packed = lockedArchive(bytes)
  if (packed) throw new Problem(`${packed} archive`, `${name} is a ${packed} archive, which this page can't open. Unpack it, then check the folder.`)
  if (isLarge) {
    if (imageKind(bytes) || isPdf(bytes) || (bytes[0] === 0x50 && bytes[1] === 0x4b) || (bytes[0] === 0x1f && bytes[1] === 0x8b)) {
      throw new Problem('too large', `${name} is larger than 50 MB.`)
    }
    return checkReadableText('This file is over 50 MB, so only the readable English text inside it was checked.')
  }

  try {
    if (imageKind(bytes)) {
      progress(`Reading the words in ${name}…`)
      const { text, findings, from, wasRead } = await checkPicture(bytes)
      const notes = [
        wasRead
          ? 'Reading words in a picture can miss things or get letters wrong, so look it over too.'
          : "The words in this picture couldn't be read, so look it over yourself.",
      ]
      if (/\.gif$/i.test(name)) notes.push('Only the first picture of an animation is checked.')
      const where = (f: Finding) => (f.start < from ? 'hidden in the file' : 'visible in the picture')
      return { report: { text, findings, where, notes, nothing: 'No secrets or hidden details were found.' } }
    }
    if (isPdf(bytes)) {
      const report = await scanPdf(
        bytes,
        (page, pages, isScan) => progress(`${isScan ? 'Reading scanned' : 'Checking'} page ${page} of ${pages} in ${name}…`, true),
        isStopped,
        extraRules,
      )
      return { report: { ...report, where: (f) => placeOf(f, report.places), notes: pdfNotes(report) } }
    }
    const zip = openZip(bytes)
    if (zip && isOffice(zip)) {
      const inside = (picture: Uint8Array<ArrayBuffer>, pictureName: string) => {
        progress(`Reading ${pictureName} inside ${name}…`, true)
        return imageKind(picture) ? checkPicture(picture) : Promise.resolve(null)
      }
      const report = await scanOffice(zip, extraRules, inside, isStopped)
      return { report: { ...report, where: (f) => placeOf(f, report.places) } }
    }
    checkLockedOffice(bytes, name)
    const inside = await unpack(bytes, name)
    if (inside) return { report: { text: '', findings: [], where: () => '', notes: [] }, inside }
  } catch (error) {
    if (error instanceof Problem) throw error
    if (error instanceof RangeError) throw new Problem('too large', `${name} is too large to check once it's unpacked.`)
    if (error instanceof Error && error.name === 'PasswordException') {
      throw new Problem('locked with a password', `${name} needs a password to open. Save a copy without one, then try again.`)
    }
    throw new Problem('damaged', `${name} couldn't be read. It may be damaged.`)
  }

  const text = decodeText(bytes)
  if (text === null && isOldOffice(bytes)) {
    return checkReadableText('This looks like an older Office file, so only the readable English text inside it was checked. For a full check, save it as .docx, .xlsx or .pptx first.')
  }
  if (text === null) {
    return checkReadableText("This type of file can only be partly checked: just the readable English text inside it, not anything that's compressed, encrypted, spoken or shown.")
  }
  if (file.size > MAX_BYTES) return checkReadableText('This file is over 10 MB, so only the English text in it was checked.')
  const findings = scan(text, [...rulesFor(name), ...extraRules])
  const lines = linesOf(text, findings)
  return { report: { text, findings, where: (_, i) => lines[i], notes: [] } }
}
