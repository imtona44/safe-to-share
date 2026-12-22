import { getDocument, Util, type PDFPageProxy } from 'pdfjs-dist'
// Importing the worker makes pdf.js run on the page itself. A separate worker
// file can't be loaded when the page is opened by double-clicking.
import 'pdfjs-dist/build/pdf.worker.mjs'
import jbig2 from 'pdfjs-dist/wasm/jbig2.wasm?url&inline'
import openjpeg from 'pdfjs-dist/wasm/openjpeg.wasm?url&inline'
import { unpack } from './embedded.ts'
import { isFlat } from './flat.ts'
import { readPicture } from './ocr.ts'
import { rulesFor, scan, scanPicture, type Finding, type Rule } from './scan.ts'

export type PdfReport = {
  text: string
  findings: Finding[]
  /** Where each part of `text` came from, in order. */
  places: { start: number; name: string }[]
  /** Pages read from a picture, because they have little or no text of their own. */
  scannedPages: number
  /** Pages where no words could be read, either way. */
  pagesWithoutText: number
  unreadableFonts: boolean
  pages: number
  /** Fewer than `pages` if it was stopped early. */
  pagesChecked: number
}

const decoders: Record<string, string> = { 'jbig2.wasm': jbig2, 'openjpeg.wasm': openjpeg }
const MAX_CANVAS = 2500
// About 250 dots per inch for a letter-size page, which the text reader needs.
const SCAN_SIZE = 3000
// Scans can still have a little text, such as a page number.
const FEW_LETTERS = 100

export const isPdf = (bytes: Uint8Array) =>
  new TextDecoder('latin1').decode(bytes.subarray(0, 1024)).includes('%PDF-')

export async function scanPdf(
  bytes: Uint8Array,
  onPage: (page: number, pages: number, isScan: boolean) => void,
  isStopped: () => boolean,
  extraRules: Rule[],
): Promise<PdfReport> {
  let unreadableFonts = false

  // Hands pdf.js the decoders for scanned images from inside this file.
  class EmbeddedData {
    async fetch({ filename }: { kind: string; filename: string }) {
      const data = decoders[filename]
      if (!data) {
        // Only character maps for some Chinese, Japanese and Korean fonts.
        unreadableFonts = true
        throw new Error(`${filename} is not included`)
      }
      return unpack(data)
    }
  }

  const task = getDocument({
    data: bytes,
    verbosity: 0,
    BinaryDataFactory: EmbeddedData,
    wasmUrl: 'embedded/',
    cMapUrl: 'embedded/',
  })
  try {
    const pdf = await task.promise
    const { info } = (await pdf.getMetadata()) as { info: Record<string, unknown> }
    const extra: Finding[] = []
    const places = [{ start: 0, name: 'in the file details' }]
    let text = ''
    let pagesWithoutText = 0
    let scannedPages = 0
    let pagesChecked = 0
    const scans: { start: number; end: number; pageText: string }[] = []

    for (const key of ['Author', 'Title', 'Subject', 'Keywords']) {
      const value = info[key]
      if (typeof value !== 'string' || !value.trim()) continue
      text += `${key}: `
      if (key === 'Author') {
        extra.push({ start: text.length, end: text.length + value.length, label: 'Author name', confidence: 'high' })
      }
      text += value + '\n'
    }

    for (let n = 1; n <= pdf.numPages && !isStopped(); n++) {
      onPage(n, pdf.numPages, false)
      const page = await pdf.getPage(n)
      const found = await readPage(page)
      places.push({ start: text.length, name: `on page ${n}` })
      for (const { start, end } of found.hidden) {
        extra.push({ start: text.length + start, end: text.length + end, label: 'Hidden text', confidence: 'high' })
      }
      text += found.text + '\n'

      const notes = await readNotes(page)
      if (notes) {
        places.push({ start: text.length, name: `in a comment or form field on page ${n}` })
        text += notes + '\n'
      }

      if (found.text.trim().length < FEW_LETTERS) {
        onPage(n, pdf.numPages, true)
        const { canvas } = await drawPage(page, SCAN_SIZE)
        const words = (await readPicture(canvas)) ?? ''
        canvas.width = 0
        if (words.trim()) {
          scannedPages++
          places.push({ start: text.length, name: `in the picture of page ${n}` })
          scans.push({ start: text.length, end: text.length + words.length, pageText: found.text })
          text += words + '\n'
        } else if (!found.text.trim()) {
          pagesWithoutText++
        }
      }
      page.cleanup()
      pagesChecked++
    }

    // A secret inside hidden text is already covered by that entry.
    const secrets = withScans(text, scans, extraRules).filter((f) => !extra.some((e) => f.start >= e.start && f.end <= e.end))
    const findings = [...extra, ...secrets].sort((a, b) => a.start - b.start)
    return { text, findings, places, scannedPages, pagesWithoutText, unreadableFonts, pages: pdf.numPages, pagesChecked }
  } finally {
    await task.destroy()
  }
}

/** Scans the whole text, using the looser picture rules for the parts read from scans. */
function withScans(text: string, scans: { start: number; end: number; pageText: string }[], extraRules: Rule[]): Finding[] {
  const findings = scan(text, [...rulesFor(''), ...extraRules])
  for (const { start, end, pageText } of scans) {
    const inPicture = scanPicture(text.slice(start, end), extraRules).map((f) => ({ ...f, start: f.start + start, end: f.end + start }))
    for (const f of inPicture) {
      const same = findings.findIndex((other) => other.start < f.end && other.end > f.start)
      if (same >= 0) findings.splice(same, 1)
      findings.push(f)
    }
    // Text that is on the page as text was already found there.
    const repeated = (f: Finding) => f.start >= start && f.end <= end && pageText.includes(text.slice(f.start, f.end))
    for (let i = findings.length - 1; i >= 0; i--) if (repeated(findings[i])) findings.splice(i, 1)
  }
  return findings
}

async function drawPage(page: PDFPageProxy, longestSide: number, maxScale = Infinity) {
  const natural = page.getViewport({ scale: 1 })
  const viewport = page.getViewport({ scale: Math.min(maxScale, longestSide / Math.max(natural.width, natural.height)) })
  const canvas = document.createElement('canvas')
  canvas.width = Math.ceil(viewport.width)
  canvas.height = Math.ceil(viewport.height)
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  await page.render({ canvas, canvasContext: ctx, viewport }).promise
  return { canvas, ctx, viewport }
}

async function readNotes(page: PDFPageProxy) {
  const notes = (await page.getAnnotations()) as { contentsObj?: { str: string }; fieldValue?: unknown }[]
  const values = notes
    .flatMap((note) => [note.contentsObj?.str, note.fieldValue])
    .filter((value) => typeof value === 'string' && value.trim())
  return [...new Set(values)].join('\n') // a comment and its pop-up repeat the same text
}

/** Reads a page's text, then draws the page to see which words aren't visible. */
async function readPage(page: PDFPageProxy) {
  const content = await page.getTextContent()
  const { canvas, ctx, viewport } = await drawPage(page, MAX_CANVAS, 2)
  const pixels = ctx.getImageData(0, 0, canvas.width, canvas.height).data

  let text = ''
  const hidden: { start: number; end: number }[] = []
  let run: { start: number; end: number } | undefined

  for (const item of content.items) {
    if (!('str' in item)) continue
    const style = content.styles[item.fontName]
    const [a, b, c, d, x, y] = Util.transform(viewport.transform, item.transform) as number[]
    const height = Math.hypot(c, d)

    // Too small to judge, or laid out in a way the box below doesn't fit.
    if (height >= 4 && a * d !== b * c && !style?.vertical) {
      const across = [a / Math.hypot(a, b), b / Math.hypot(a, b)]
      const up = [c / height, d / height]
      ctx.setTransform(1, 0, 0, 1, 0, 0)
      ctx.font = `100px ${style?.fontFamily ?? 'sans-serif'}`
      const ratio = (item.width * viewport.scale) / (ctx.measureText(item.str).width || 1)

      for (const m of item.str.matchAll(/\S+/g)) {
        if (!/[\p{L}\p{N}].*[\p{L}\p{N}]/u.test(m[0])) continue
        // Word positions are estimated, so check only the middle of each word.
        const from = ctx.measureText(item.str.slice(0, m.index)).width * ratio
        const wide = ctx.measureText(m[0]).width * ratio
        const corners = [0.15, 0.85].flatMap((s) =>
          [0.1, 0.55].map((t) => {
            const along = from + wide * s
            return [x + across[0] * along + up[0] * height * t, y + across[1] * along + up[1] * height * t]
          }),
        )
        const xs = corners.map((p) => p[0])
        const ys = corners.map((p) => p[1])
        const box = { left: Math.min(...xs), right: Math.max(...xs), top: Math.min(...ys), bottom: Math.max(...ys) }
        if (isFlat(pixels, canvas.width, box)) {
          const start = text.length + m.index
          if (!run) hidden.push((run = { start, end: start }))
          run.end = start + m[0].length
        } else {
          run = undefined
        }
      }
    }
    text += item.str
    if (item.hasEOL) {
      text += '\n'
      run = undefined
    }
  }
  canvas.width = 0
  return { text, hidden }
}
