import type { Unpacked } from './archive.ts'
import { drawString, setMood } from './board.ts'
import { check, count, Problem, setPrivateWords, type Report } from './check.ts'
import { groupItems, pathOf, pickFiles } from './folder.ts'
import type { Finding } from './scan.ts'
import './style.css'

const MAX_ALL_UNPACKED = 500 * 1024 * 1024
const MAX_ARCHIVE_DEPTH = 3
const MAX_ROWS = 300
const CONTEXT = 48
// More than are shown, so the same item can still be matched across files.
const MAX_KEPT_PER_FILE = 1000
/** With more clues than this, a plain list is easier to read than cards. */
const MAX_CARDS = 12
const NOTHING = 'No known patterns matched. That is not proof the file is safe, so read it through before sharing.'

const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T
const input = $<HTMLInputElement>('file')
const folderInput = $<HTMLInputElement>('folder')

function el(tag: string, className: string, ...children: (Node | string)[]) {
  const node = document.createElement(tag)
  node.className = className
  node.append(...children)
  return node
}

const shorten = (value: string) => (value.length > 80 ? value.slice(0, 80) + '…' : value)

type Item = Pick<Finding, 'label' | 'confidence'> & { where: string; whole: string; before: string; after: string }
type FileResult = { file: File; items: Item[]; total: number; notes: string[] }

/** Each finding with where it is and the part of its line around it. */
function itemsOf({ text, findings, where }: Report): Item[] {
  return findings.slice(0, MAX_KEPT_PER_FILE).map((f, i) => {
    const lineEnd = text.indexOf('\n', f.end)
    const from = Math.max(text.lastIndexOf('\n', f.start - 1) + 1, f.start - CONTEXT)
    const to = Math.min(lineEnd < 0 ? text.length : lineEnd, f.end + CONTEXT)
    return {
      label: f.label,
      confidence: f.confidence,
      where: where(f, i),
      whole: text.slice(f.start, f.end),
      before: text.slice(from, f.start),
      after: text.slice(f.end, to),
    }
  })
}

// ---- What's on the board

function clue({ label, confidence, where, whole, before, after }: Item) {
  const meta = el('div', 'meta', el('strong', '', label), ` ${where}`)
  if (confidence === 'possible') meta.append(el('span', 'possible', 'Possible match'))
  return el('li', 'finding', meta, el('code', '', before, el('mark', '', shorten(whole)), after))
}

function showBoard(title: string, notes: string[], clues: Node[], more = 0) {
  if (more > 0) clues.push(el('li', 'finding', `And ${more.toLocaleString()} more.`))
  $('board-title').textContent = title
  $('board-note').textContent = notes.join(' ')
  $('findings').className = clues.length > MAX_CARDS ? 'list' : 'cards'
  $('findings').replaceChildren(...clues)
  $('results').scrollTop = 0
  drawString()
}

function showFile({ file, items, total, notes }: FileResult) {
  const shown = items.slice(0, MAX_ROWS)
  showBoard(pathOf(file), notes, shown.map(clue), total - shown.length)
}

type Group = ReturnType<typeof groupItems<Item, FileResult>>['shared'][number]

function showGroup({ item, spots, files }: Group) {
  const places = spots.slice(0, MAX_ROWS).map(({ result, item: { where } }) => {
    const link = el('button', 'link', pathOf(result.file))
    link.addEventListener('click', () => {
      showFile(result)
      $('board-title').focus()
    })
    return el('li', 'place', link, ` ${where}`)
  })
  if (spots.length > places.length) places.push(el('li', 'place', `And ${(spots.length - places.length).toLocaleString()} more.`))
  const list = el('li', 'finding wide', el('div', 'meta', el('strong', '', `The same in ${count(files.size, 'file')}`)), el('code', '', el('mark', '', shorten(item.whole))), el('ul', 'places', ...places))
  showBoard(item.label, [], [list])
}

/** Lists what repeats first, once each, then the files with something of their own. */
function showResults(results: FileResult[]) {
  const { shared, rest } = groupItems(results)
  const buttons: HTMLElement[] = []
  const entry = (name: string, about: string, show: () => void) => {
    const button = el('button', 'entry', el('span', '', name), el('b', '', about))
    button.addEventListener('click', () => {
      for (const other of buttons) other.removeAttribute('aria-current')
      button.setAttribute('aria-current', 'true')
      show()
      // On a phone the board is below the list.
      if (matchMedia('(max-width: 799px)').matches) $('results').scrollIntoView()
    })
    buttons.push(button)
    return el('li', '', button)
  }
  const sharedRows = shared.slice(0, MAX_ROWS).map((group) => entry(group.item.label, count(group.files.size, 'file'), () => showGroup(group)))
  const fileRows = rest.slice(0, MAX_ROWS).map(({ result }) => entry(pathOf(result.file), result.total.toLocaleString(), () => showFile(result)))
  // A single file is listed even when it has nothing, so its name isn't lost.
  if (!fileRows.length && !sharedRows.length && results.length) fileRows.push(entry(pathOf(results[0].file), '0', () => showFile(results[0])))
  if (rest.length > MAX_ROWS) fileRows.push(el('li', 'more', `And ${(rest.length - MAX_ROWS).toLocaleString()} more files.`))

  $('shared').hidden = !sharedRows.length
  $('shared-list').replaceChildren(...sharedRows)
  $('own').hidden = !fileRows.length
  $('file-list').replaceChildren(...fileRows)
  buttons[0]?.setAttribute('aria-current', 'true')
  $('results').hidden = false // first, as the string is drawn from where the cards are
  if (shared.length) showGroup(shared[0])
  else if (results.length) showFile(rest[0]?.result ?? results[0])
  else showBoard('Nothing found', [], [])
}

// ---- Checking

let latest = 0

/** Clears the page for a new check, and returns whether that check is still the newest. */
function begin(message: string) {
  const run = ++latest
  for (const id of ['results', 'shared', 'own', 'stop']) $(id).hidden = true
  for (const id of ['error', 'summary', 'note']) $(id).textContent = ''
  $('progress').textContent = message
  $('start').hidden = message !== ''
  $('intro').hidden = message !== ''
  setMood(message ? 'busy' : 'idle')
  return () => run === latest
}

function fail(message: string) {
  $('progress').textContent = ''
  $('stop').hidden = true
  $('start').hidden = true
  $('error').textContent = message
  setMood('found')
}

/** Turns what was in an archive into files, as if they came from a folder. */
function asFiles(inside: Unpacked[], root: string, outer = '') {
  return inside.map(({ path, bytes }) => {
    const file = new File([bytes], path.split('/').at(-1)!)
    Object.defineProperty(file, 'webkitRelativePath', { value: `${root}/${outer}${path}` })
    return file
  })
}

async function run(all: File[], name: string) {
  const { files, skipped: skippedFolders } = pickFiles(all)
  const skipped = new Set(skippedFolders)
  const depths = new Map<File, number>()
  const partly: string[] = []
  const isSingle = all.length === 1 && !all[0].webkitRelativePath
  const isCurrent = begin(isSingle ? `Reading ${name}…` : `Checking ${count(files.length, 'file')}…`)
  const results: FileResult[] = []
  const problems = new Map<string, string[]>()
  let isArchive = false
  let unpacked = 0
  let stopped = false
  $('stop').hidden = false
  $('stop').onclick = () => (stopped = true)

  let done = 0
  let lastPause = 0
  for (const file of files) {
    const progress = (message: string) => {
      if (!isCurrent()) return
      $('progress').textContent = files.length > 1 ? `File ${(done + 1).toLocaleString()} of ${files.length.toLocaleString()}: ${message}` : message
    }
    if (performance.now() - lastPause > 50) {
      // Lets the page update, and Stop be clicked.
      progress(files.length > 1 ? pathOf(file) : `Reading ${file.name}…`)
      await new Promise((next) => setTimeout(next))
      lastPause = performance.now()
      if (!isCurrent()) return
    }
    if (stopped) break
    try {
      const { report, inside, partly: isPartly } = await check(file, progress, () => stopped || !isCurrent())
      if (isPartly) partly.push(pathOf(file))
      if (inside) {
        const depth = (depths.get(file) ?? 0) + 1
        unpacked += inside.reduce((sum, { bytes }) => sum + bytes.length, 0)
        if (depth > MAX_ARCHIVE_DEPTH || unpacked > MAX_ALL_UNPACKED) throw new Problem('too much packed inside', `${name} has too much packed inside it. Unpack it, then check the folder.`)
        // They join the end of the list, so archives inside archives work too.
        const isOutermost = isSingle && depth === 1
        const more = pickFiles(asFiles(inside, name, isOutermost ? '' : `${pathOf(file)}/`))
        for (const folder of more.skipped) skipped.add(folder)
        for (const next of more.files) depths.set(next, depth)
        files.push(...more.files)
        isArchive = true
      } else if (report.findings.length || isSingle && !isArchive) {
        results.push({ file, items: itemsOf(report), total: report.findings.length, notes: report.findings.length ? report.notes : [report.nothing ?? NOTHING, ...report.notes] })
      }
    } catch (error) {
      if (!isCurrent()) return
      if (isSingle && !isArchive) return fail(error instanceof Problem ? error.message : `${name} couldn't be checked.`)
      const reason = error instanceof Problem ? error.reason : 'unreadable'
      problems.set(reason, [...(problems.get(reason) ?? []), pathOf(file)])
    }
    if (!isCurrent()) return
    if (stopped) break // this file may be only partly checked
    done++
  }

  const total = results.reduce((sum, r) => sum + r.total, 0)
  const notes: string[] = []
  if (!isSingle || isArchive) {
    const checked = files.length - (isSingle ? 1 : 0)
    notes.push(stopped ? `Stopped early: only ${done.toLocaleString()} of ${count(files.length, 'file')} checked.` : `Went through ${count(checked, 'file')}.`)
    if (!total) notes.push('That is not proof the files are safe, so look through them before sharing.')
    if (skipped.size) notes.push(`Skipped ${[...skipped].join(', ')}.`)
    const some = (paths: string[]) => paths.slice(0, 3).join(', ') + (paths.length > 3 ? ` and ${(paths.length - 3).toLocaleString()} more` : '')
    if (partly.length) notes.push(`Only partly checked: ${some(partly)}.`)
    for (const [reason, paths] of problems) notes.push(`Not checked (${reason}): ${some(paths)}.`)
  }
  $('progress').textContent = ''
  $('stop').hidden = true
  const where = isSingle && !isArchive ? name : `${count(results.length, 'file')} from ${name}`
  $('summary').textContent = total ? `${count(total, 'item')} found in ${where}` : `Nothing found in ${name}`
  $('note').textContent = notes.join(' ')
  setMood(total ? 'found' : 'clean')
  showResults(results)
  $('summary').focus()
}

/** The last files checked, to go through again when the private words change. */
let lastFiles: File[] = []

/** Starts on whatever was chosen or dropped. */
function start(files: File[]) {
  lastFiles = files
  setPrivateWords($<HTMLTextAreaElement>('words').value)
  if (!files.length) return
  const isSingle = files.length === 1 && !files[0].webkitRelativePath
  void run(files, isSingle ? files[0].name : files[0].webkitRelativePath.split('/')[0] || 'your files')
}

for (const picker of [input, folderInput]) {
  picker.addEventListener('change', () => {
    const files = [...(picker.files ?? [])]
    picker.value = '' // so the same choice works again after an edit
    start(files)
  })
}
for (const id of ['choose-files', 'start']) $(id).addEventListener('click', () => input.click())
$('choose-folder').addEventListener('click', () => {
  // Browsers can take several seconds to list a big folder.
  begin('Waiting for the folder. A big one can take a moment…')
  folderInput.click()
})
folderInput.addEventListener('cancel', () => begin(''))
$('words').addEventListener('change', () => start(lastFiles))

// The whole window accepts drops, so a near miss doesn't navigate away.
addEventListener('dragover', (e) => {
  e.preventDefault()
  $('board').classList.add('over')
})
addEventListener('dragleave', (e) => {
  if (!e.relatedTarget) $('board').classList.remove('over')
})
addEventListener('drop', (e) => {
  e.preventDefault()
  $('board').classList.remove('over')
  const dropped = [...(e.dataTransfer?.items ?? [])]
  if (dropped.some((item) => item.webkitGetAsEntry()?.isDirectory)) {
    // Browsers block this for pages opened from disk, but allow the button.
    begin('')
    return fail("Your browser doesn't let this page read a dropped folder. Use the “Choose a folder” button instead.")
  }
  start([...(e.dataTransfer?.files ?? [])])
})

setMood('idle')
