import model from '../node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz?url&inline'
import engine from '../node_modules/tesseract-wasm/dist/tesseract-core.wasm?url&inline'
import { unpack } from './embedded.ts'
import OcrWorker from './ocr.worker.ts?worker&inline'

const LONGEST_SIDE = 3000
const TIME_LIMIT = 30_000

type Picture = ImageBitmap | HTMLCanvasElement

/** Returns the words visible in a picture, or null if reading fails. */
export async function readPicture(picture: Picture): Promise<string | null> {
  if (Math.min(picture.width, picture.height) < 16) return '' // an icon, too small for words
  try {
    const image = getPixels(picture)
    return await recognize({ ...(await (reader ??= unpackReader())), image })
  } catch (error) {
    console.warn("Couldn't read the words in this picture:", error)
    return null
  }
}

/** Kept after the first use, so later pictures and pages start faster. */
let reader: ReturnType<typeof unpackReader> | undefined

async function unpackReader() {
  const unzipped = new Blob([unpack(model)]).stream().pipeThrough(new DecompressionStream('gzip'))
  return { engine: unpack(engine), model: await new Response(unzipped).arrayBuffer() }
}

function getPixels(picture: Picture) {
  // Screen text is small, and reads far more accurately at double size.
  const scale = Math.min(2, LONGEST_SIDE / Math.max(picture.width, picture.height))
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(picture.width * scale))
  canvas.height = Math.max(1, Math.round(picture.height * scale))
  const ctx = canvas.getContext('2d', { willReadFrequently: true })!
  ctx.fillStyle = '#fff' // behind transparent pictures
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.imageSmoothingQuality = 'high'
  ctx.drawImage(picture, 0, 0, canvas.width, canvas.height)
  return ctx.getImageData(0, 0, canvas.width, canvas.height)
}

function recognize(job: { engine: Uint8Array; model: ArrayBuffer; image: ImageData }) {
  const worker = new OcrWorker()
  return new Promise<string>((resolve, reject) => {
    worker.onmessage = (event) => resolve(event.data)
    worker.onerror = (event) => reject(new Error(event.message || 'The text reader was blocked'))
    setTimeout(() => reject(new Error('Text recognition took too long')), TIME_LIMIT)
    worker.postMessage(job)
  }).finally(() => worker.terminate())
}
