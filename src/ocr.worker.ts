import { createOCREngine } from 'tesseract-wasm'

// Runs in the background, because reading a picture can take a few seconds.
addEventListener('message', async ({ data }: MessageEvent<{ engine: Uint8Array; model: ArrayBuffer; image: ImageData }>) => {
  const ocr = await createOCREngine({ wasmBinary: data.engine })
  ocr.loadModel(data.model)
  ocr.loadImage(data.image)
  postMessage(ocr.getText())
})
// A failure above becomes an error event on the page.
addEventListener('unhandledrejection', (event) => {
  throw event.reason
})
