<picture>
  <source media="(prefers-color-scheme: dark)" srcset="logo/logo-with-name-for-dark.svg">
  <img src="logo/logo-with-name.svg" alt="Safe to share? logo: a pixel detective in a brown hat" width="420">
</picture>

# Safe to share?

[![License: MIT](https://img.shields.io/badge/license-MIT-green.svg)](LICENSE)
[![Latest release](https://img.shields.io/github/v/release/imtona44/safe-to-share)](https://github.com/imtona44/safe-to-share/releases/latest)
[![Buy Me a Coffee](https://img.shields.io/badge/Buy%20Me%20a%20Coffee-support-FFDD00?logo=buymeacoffee&logoColor=black)](https://www.buymeacoffee.com/imtona)

Drop in any file and see what it would leak before you share it. It only reports what it finds. It never changes your files.

[![A silent preview of the video: the pixel detective finds private info in files.](promo/preview.webp)](https://cdn.jsdelivr.net/gh/imtona44/safe-to-share@v1.0.0/promo/safe-to-share-promo.mp4)

[Watch the 36-second video with sound](https://cdn.jsdelivr.net/gh/imtona44/safe-to-share@v1.0.0/promo/safe-to-share-promo.mp4)

The page looks like a detective's corkboard from a retro game. The files are on the left, and what was found in the chosen one is pinned to the board on the right.

Choose a folder to check a whole project. Results are grouped by file, with anything that's the same in several files shown once at the top, and choosing a file shows each item in place.

## Get it

Download **safe-to-share.html** from the [latest release](https://github.com/imtona44/safe-to-share/releases/latest) and double-click it to open it in your browser. It's one file, with no server, install or internet needed, and you can move or copy it anywhere.

Its Content Security Policy only allows the script inside the file, and blocks that script from making network requests.

## Build it

Needs Node 22.18 or newer.

```
npm install
npm test
npm run build
```

This makes `dist/safe-to-share.html`.

## What it finds

- Known formats: private keys, AWS, GitHub, GitLab, Stripe, Slack, Google, npm and AI provider keys, and JWTs
- Passwords inside URLs
- Settings that look secret, such as `DB_PASSWORD=...` or `"apiKey": "..."` (marked as possible matches)
- Secrets in code, the way each language writes them: Python, Java, Kotlin, JavaScript, TypeScript, Go, Rust, C, C#, PHP, Ruby, Swift, SQL, shell, PowerShell, Dockerfiles, XML and notebooks are tested, and other languages work if they look similar
- Your own private words, such as a client or project name, typed into the box on the page. They match whole words in any case, and aren't saved
- Email addresses
- Card numbers, confirmed with the checksum every card number has
- Phone numbers: international (`+63 917 123 4567`), US and Canadian, and numbers starting with 0 (`0917 123 4567`)
- Unlabeled repeats of any secret above
- In PDFs: the author name, comments and form fields, and hidden text, such as words under a black box or white text on white. Scanned pages are read too
- In Word files: author and company names, comments, deleted text in tracked changes, hidden text, headers, footnotes, links and pictures
- In Excel files: hidden sheets, rows and columns, comments, formulas, saved connections, old pivot table data, links and pictures. Values next to or under a label such as Password or Phone are caught too
- In PowerPoint files: slides, speaker notes, comments, hidden slides, author names, links and pictures
- In archives (`.zip`, `.gz`, `.tar`, and formats built on them, such as `.jar`, `.odt` and `.epub`) and `.eml` emails: every file inside
- In any other file, such as a program, video, database or old Office file: the readable text inside it, and where a phone video was filmed
- In photos (JPEG, PNG, WebP, HEIC, AVIF): location, device, dates, author, captions, editing details (but not just the name of the program that made it), preview pictures, and data left after the end of the picture
- Passwords, keys, card numbers, phone numbers and emails you can see in a picture, such as a screenshot

## Limits

- Plain digits like `5551234` only count as a phone number when labeled, such as `phone: 5551234`.
- In ordinary writing, a password has to follow a word like "password is" or "PIN:". `omar / Kestrel#5` isn't caught, and neither are passwords in SQL `INSERT` lines or passed without a name, such as `BasicAuth("user", "...")`.
- Names, home addresses and ID numbers aren't detected unless you type them into the box.
- Folder scans skip `node_modules`, `.git`, `.hg`, `.svn`, `.venv`, `venv` and `__pycache__`. That means secrets in older Git commits aren't found.
- Folders have to be chosen with the button. Browsers don't let a page opened from disk read a dropped folder.
- It only knows these patterns. "Nothing found" doesn't mean a file is safe.
- Repeats aren't caught for values under 6 characters, or under 12 if they are only letters, because those would match ordinary words.
- In code, a secret is found by its name or its format. `password = "..."` is caught, but `x = "..."` isn't unless the value is a known kind of key.
- Unquoted passwords made only of letters are caught in settings files (`.env`, YAML, `.properties`, `.ini`, `.toml`), but not in other files, to avoid flagging ordinary code.
- Files without their own support are only partly checked: just the English text that's readable inside them. Anything compressed, encrypted, spoken or shown in a video isn't checked. The page says when this happens.
- 7z, RAR, XZ, BZ2 and Zstandard archives have to be unpacked first. Archives with a password can't be opened.
- Only the newer Office files get a full check: `.docx`, `.xlsx`, `.pptx` and their macro versions. Embedded files, macros and white-on-white text in them aren't checked.
- Reading words in pictures isn't perfect. It works best on clear screenshots in English, and can miss a secret or get letters wrong.
- Scanned PDF pages are read as pictures, at a second or more each, with the same limits. Pages scanned sideways can't be read. Pictures on a page that also has normal text aren't read, and files attached to a PDF aren't checked.
- Some Chinese, Japanese and Korean PDFs use fonts it can't read. It says so when that happens.
- HEIC and AVIF photos are checked less thoroughly. Most browsers can't open HEIC, so its visible words aren't read.

## Credits

PDFs are read with [PDF.js](https://mozilla.github.io/pdf.js/) by Mozilla (Apache 2.0), which is built into the file along with its image decoders. Words in pictures are read with [tesseract-wasm](https://github.com/robertknight/tesseract-wasm) (BSD 2-Clause), a build of [Tesseract](https://github.com/tesseract-ocr/tesseract) (Apache 2.0), and its English data. The page uses the fonts [Press Start 2P](https://fonts.google.com/specimen/Press+Start+2P) and [VT323](https://fonts.google.com/specimen/VT323) (both SIL Open Font License). The pixel art is original. The music in the video is [Covert Action](https://opengameart.org/content/covert-action) by Congus Bongus (CC0). The full license texts are in [THIRD-PARTY-LICENSES.txt](THIRD-PARTY-LICENSES.txt).

## Support

Safe to share? is free. If it caught something before you sent it, you can buy me a coffee.

<a href="https://www.buymeacoffee.com/imtona"><img src="https://cdn.buymeacoffee.com/buttons/v2/default-yellow.png" alt="Buy Me a Coffee" height="50"></a>

## License

MIT. See [LICENSE](LICENSE).
