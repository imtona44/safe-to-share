import { createHash } from 'node:crypto'
import { defineConfig, type Plugin } from 'vite'

const hash = (code: string) => `'sha256-${createHash('sha256').update(code).digest('base64')}'`

/**
 * Puts the script and styles inside the HTML, because browsers refuse to load
 * module scripts from separate files when a page is opened by double-clicking.
 * The policy allows exactly that script and those styles, and no network access.
 */
const singleFile: Plugin = {
  name: 'single-file',
  apply: 'build',
  enforce: 'post',
  generateBundle(_, bundle) {
    let js = ''
    let css = ''
    for (const [name, file] of Object.entries(bundle)) {
      if (file.type === 'chunk') js += file.code
      else if (name.endsWith('.css')) css += file.source
      else if (name === 'index.html') continue
      else this.error(`${name} would be left outside the page`)
      delete bundle[name]
    }
    // Escape what the HTML parser would act on or alter, which would also break the hash.
    js = js
      .replaceAll('</script', '<\\/script')
      .replaceAll('<!--', '\\x3C!--')
      .replaceAll('\0', '\\x00')
      .replaceAll('\r', '\\r')

    const page = bundle['index.html']
    if (page?.type !== 'asset' || !js || !css) this.error('Expected a page, a script and styles')
    const csp = [
      "default-src 'none'",
      // WebAssembly reads text in pictures and decodes some scanned PDFs.
      `script-src ${hash(js)} 'wasm-unsafe-eval'`,
      `style-src ${hash(css)}`,
      'worker-src blob:', // the text reader, which is also inside this file
      'img-src data:',
      'font-src data:',
      "base-uri 'none'",
      "form-action 'none'",
    ].join('; ')

    const html = String(page.source)
      .replace(/\s*<script type="module"[^>]*src=[^>]*><\/script>/, '')
      .replace(/\s*<link rel="stylesheet"[^>]*>/, '')
      .replace('<meta charset="utf-8" />', (m) => `${m}\n    <meta http-equiv="Content-Security-Policy" content="${csp}" />`)
      .replace('</head>', () => `  <style>${css}</style>\n    <script type="module">${js}</script>\n  </head>`)
    delete bundle['index.html']
    this.emitFile({ type: 'asset', fileName: 'safe-to-share.html', source: html })
  },
}

/**
 * tesseract-wasm works out web addresses for its own files, which fails inside
 * an embedded worker. They aren't needed: the page hands it everything directly.
 */
const noFileAddresses = (): Plugin => ({
  name: 'no-file-addresses',
  enforce: 'pre',
  transform(code, id) {
    if (!id.includes('tesseract-wasm/dist/lib.js')) return
    const changed = code.replace(/new URL\("[^"]+",\s*import\.meta\.url\)\.href/g, '""')
    if (changed === code) this.error('tesseract-wasm has changed. Check that this fix is still needed.')
    return { code: changed, map: null }
  },
})

export default defineConfig({
  build: { assetsInlineLimit: 1024 * 1024 }, // fonts go inside the page too
  plugins: [singleFile],
  worker: { plugins: () => [noFileAddresses()] },
})
