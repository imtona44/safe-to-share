import { isHarmless, isPhone, rulesFor, scan, type Finding, type Rule } from './scan.ts'
import type { Zip } from './zip.ts'

export type OfficeReport = {
  text: string
  findings: Finding[]
  /** Where each part of `text` came from, in order. */
  places: { start: number; name: string }[]
  notes: string[]
}

/** What was found in a picture inside the document. */
export type PictureFindings = { text: string; findings: Finding[] }

type Cell = { start: number; end: number; column: number }
type Tag = { name: string; closes: boolean; attributes: string; text: string }

export const isOffice = ({ names }: Zip) => names.some((name) => /^(?:word\/document\d*|xl\/workbook|ppt\/presentation)\.xml$/.test(name))

const unescape = (text: string) =>
  text.replace(/&(?:#x([\da-f]+)|#(\d+)|(amp|lt|gt|quot|apos));/gi, (whole, hex, decimal, name) => {
    if (name) return { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" }[name as string] ?? whole
    const code = hex ? parseInt(hex, 16) : Number(decimal)
    return code <= 0x10ffff ? String.fromCodePoint(code) : ''
  })

/** Walks through XML. Names come without their prefix, so `w:t` is `t`. */
function* tags(xml: string): Generator<Tag> {
  for (const m of xml.matchAll(/<([^<>]*)>|([^<]+)/g)) {
    if (m[2] !== undefined) {
      yield { name: '', closes: false, attributes: '', text: m[2] }
      continue
    }
    const parts = /^(\/?)(?:[\w.-]+:)?([\w.-]+)([^]*)$/.exec(m[1])
    if (parts) yield { name: parts[2], closes: parts[1] === '/', attributes: parts[3], text: '' }
  }
}

const patterns = new Map<string, RegExp>()

function attribute(attributes: string, name: string) {
  let pattern = patterns.get(name)
  if (!pattern) patterns.set(name, (pattern = new RegExp(`(?:^|[\\s:])${name}="([^"]*)"`)))
  const m = pattern.exec(attributes)
  return m ? unescape(m[1]) : ''
}

/** The text of every element with one of these names. */
function* textOf(xml: string, ...names: string[]) {
  let value: string | undefined
  for (const tag of tags(xml)) {
    if (names.includes(tag.name)) {
      if (tag.closes && value !== undefined) yield value
      value = tag.closes || tag.attributes.endsWith('/') ? undefined : ''
    } else if (value !== undefined) value += unescape(tag.text)
  }
}

/** Shapes are stored twice, for new and old versions of Word. Drops the old one. */
function dropFallbacks(xml: string) {
  if (!xml.includes('<mc:Fallback')) return xml
  let out = ''
  let kept = 0
  let depth = 0
  for (const m of xml.matchAll(/<(\/?)mc:Fallback\b[^>]*?(\/?)>/g)) {
    if (m[2]) continue
    if (!m[1] && depth++ === 0) out += xml.slice(kept, m.index)
    else if (m[1] && --depth === 0) kept = m.index + m[0].length
  }
  return out + xml.slice(kept)
}

const PIVOT_RECORDS = /^xl\/pivotCache\/pivotCacheRecords\d*\.xml$/
const POWERPOINT_COMMENTS = /^ppt\/comments\/.*\.xml$/
const EXCEL_COMMENTS = /^xl\/(?:comments\d*|comments\/comment\d*|threadedComments\/.*)\.xml$/

const isOn = (value: string) => value === '1' || value === 'true' || value === 'on'

export async function scanOffice(
  zip: Zip,
  extraRules: Rule[],
  readPicture: (bytes: Uint8Array<ArrayBuffer>, name: string) => Promise<PictureFindings | null>,
  isStopped: () => boolean,
): Promise<OfficeReport> {
  const sources = new Map<string, string>()
  const xml = async (name: string) => {
    if (!zip.names.includes(name)) return ''
    let source = sources.get(name)
    if (source === undefined) sources.set(name, (source = dropFallbacks(new TextDecoder().decode(await zip.read(name)))))
    return source
  }
  const named = (pattern: RegExp) => zip.names.filter((name) => pattern.test(name)).sort()

  let text = ''
  const places: OfficeReport['places'] = []
  const extra: Finding[] = []
  const notes: string[] = []
  const inPicture = new Set<Finding>()
  const place = (name: string) => places.push({ start: text.length, name })
  const flag = (label: string, start: number, end: number, confidence: Finding['confidence'] = 'high') =>
    extra.push({ start, end, label, confidence })
  const add = (label: string, value: string) => {
    if (!value.trim()) return
    flag(label, text.length, text.length + value.length)
    text += value + '\n'
  }

  const addAll = (values: Iterable<string>) => {
    for (const value of values) text += value + '\n'
  }

  /** Adds the text of a Word part, noting text that's deleted or hidden. */
  const addWord = (source: string) => {
    const tables: { rows: Cell[][]; cell: number }[] = []
    let inside = ''
    let hidden = false
    let last: Finding | undefined
    for (const { name, closes, attributes, text: raw } of tags(source)) {
      const table = tables.at(-1)
      if (!name) {
        if (!inside) continue
        const value = unescape(raw)
        const label = inside === 'delText' ? 'Deleted text' : hidden ? 'Hidden text' : ''
        if (label && value.trim()) {
          // Word splits sentences into many pieces, so join the ones that touch.
          if (last?.label === label && last.end === text.length) last.end += value.length
          else extra.push((last = { start: text.length, end: text.length + value.length, label, confidence: 'high' }))
        }
        text += value
      } else if (/^(?:t|delText|instrText)$/.test(name)) inside = closes || attributes.endsWith('/') ? '' : name
      else if (name === 'r' && !closes) hidden = false
      else if (name === 'vanish' && !closes) hidden = !/val="(?:0|false|off)"/.test(attributes)
      else if (name === 'tab' && !attributes.includes('pos=')) text += '\t'
      else if (name === 'br' || name === 'cr') text += '\n'
      else if (name === 'p' && closes) text += table ? ' ' : '\n'
      else if (name === 'tbl') closes ? tables.pop() : tables.push({ rows: [], cell: 0 })
      else if (name === 'tr' && table) closes ? (text += '\n') : table.rows.push([])
      else if (name === 'tc' && table) {
        const row = table.rows.at(-1)
        if (!closes) table.cell = text.length
        else if (row) {
          row.push({ start: table.cell, end: text.length, column: row.length })
          text += '\t'
        }
      }
      if (name === 'tbl' && closes && table) flagLabeled(table.rows)
    }
    text += '\n'
  }

  /** Finds values next to or under a label, such as a "Password" column. */
  const flagLabeled = (rows: Cell[][]) => {
    const valueOf = (cell: Cell | undefined) => (cell ? text.slice(cell.start, cell.end).trim() : '')
    const check = (cell: Cell | undefined, isSecret: boolean) => {
      const value = valueOf(cell)
      if (!cell || value.length < 4 || labelKind(value)) return
      if (isSecret ? isHarmless(value) && !/^\d+$/.test(value) : !isPhone(value)) return
      const start = cell.start + text.slice(cell.start, cell.end).indexOf(value)
      flag(isSecret ? 'Secret setting' : 'Phone number', start, start + value.length, 'possible')
    }
    const columns = new Map<number, 'secret' | 'phone'>()
    rows.forEach((row, r) => {
      row.forEach((cell, i) => {
        const kind = labelKind(valueOf(cell))
        const under = columns.get(cell.column)
        if (!kind) {
          if (under) check(cell, under === 'secret')
          return
        }
        const right = row[i + 1]
        const below = valueOf(rows[r + 1]?.find((c) => c.column === cell.column))
        const filled = row.filter((c) => valueOf(c)).length
        // "Name | Password | Email" is a heading. "Password | hunter22" is a label and its value.
        const isHeading = below !== '' && !under && (filled > 2 || filled === 1 || /^[a-z ]+$/i.test(valueOf(right)) || !right)
        if (isHeading) columns.set(cell.column, kind)
        else check(right, kind === 'secret')
      })
    })
  }

  // Who made it.
  place('in the file details')
  const [CORE, APP] = ['docProps/core.xml', 'docProps/app.xml']
  for (const [label, part, name] of [
    ['Author name', CORE, 'creator'],
    ['Last edited by', CORE, 'lastModifiedBy'],
    ['Author name', APP, 'Manager'],
    ['Company name', APP, 'Company'],
  ]) {
    for (const value of textOf(await xml(part), name)) add(label, value)
  }
  addAll(textOf(await xml(CORE), 'title', 'subject', 'keywords', 'description'))
  addAll(textOf(await xml('docProps/custom.xml'), 'lpwstr', 'lpstr'))

  if (zip.names.some((name) => name.startsWith('word/'))) await readWord()
  else if (zip.names.includes('ppt/presentation.xml')) await readPowerPoint()
  else await readExcel()

  // Links and connections can hold addresses, folder names and passwords.
  for (const name of named(/^(?:word|xl|ppt)\/.*\.rels$/)) {
    for (const tag of tags(await xml(name))) {
      if (attribute(tag.attributes, 'TargetMode') !== 'External') continue
      place('in a link')
      const target = safeDecode(attribute(tag.attributes, 'Target'))
      if (/^(?:file:|[a-z]:[\\/]|\\\\)/i.test(target)) add('Folder on your computer', target)
      else text += target + '\n'
    }
  }
  for (const part of named(/^(?:word|xl|ppt)\/charts\/chart[\w]*\.xml$/)) {
    place('in a chart')
    addAll(textOf(await xml(part), 'v', 't'))
  }

  const media = named(/^(?:word|xl|ppt)\/media\//)
  let unread = 0
  for (const name of media) {
    if (isStopped()) break
    const found = await readPicture(await zip.read(name), name.split('/').at(-1)!)
    if (!found) unread++
    else {
      place(`in the picture ${name.split('/').at(-1)}`)
      for (const f of found.findings) {
        const shifted = { ...f, start: f.start + text.length, end: f.end + text.length }
        extra.push(shifted)
        inPicture.add(shifted)
      }
      text += found.text + '\n'
    }
  }
  if (isStopped()) notes.push('Stopped early, so not everything was checked.')
  if (unread) notes.push(`${unread} of the ${media.length} pictures inside couldn't be read.`)
  if (named(/\/embeddings\//).length) notes.push("Files embedded inside it weren't checked.")

  // Something already listed as hidden or deleted doesn't need listing twice.
  const covers = (a: Finding, b: Finding) => b.start >= a.start && b.end <= a.end
  const main = extra.filter((f) => inPicture.has(f) || (f.label !== 'Secret setting' && f.label !== 'Phone number'))
  const secrets = scan(text, [...rulesFor(''), ...extraRules]).filter((f) => !main.some((e) => covers(e, f)))
  const labeled = extra.filter((f) => !main.includes(f) && ![...main, ...secrets].some((e) => f.start < e.end && f.end > e.start))
  return { text, findings: [...main, ...secrets, ...labeled].sort((a, b) => a.start - b.start), places, notes }

  async function readWord() {
    const parts: [RegExp, string][] = [
      [/^word\/document\d*\.xml$/, 'in the document'],
      [/^word\/header\d*\.xml$/, 'in a page header'],
      [/^word\/footer\d*\.xml$/, 'in a page footer'],
      [/^word\/(?:footnotes|endnotes)\.xml$/, 'in a footnote'],
      [/^word\/comments\.xml$/, 'in a comment'],
    ]
    const people = new Set<string>()
    for (const [pattern, name] of parts) {
      for (const file of named(pattern)) {
        const source = await xml(file)
        place(name)
        addWord(source)
        for (const m of source.matchAll(/\bw:author="([^"]+)"/g)) people.add(unescape(m[1]))
      }
    }
    place('on comments or tracked changes')
    for (const person of people) add('Author name', person)
    await addAccounts('word/people.xml')
    addCommentCount((await xml('word/comments.xml')).match(/<w:comment\s/g)?.length ?? 0)
  }

  function addCommentCount(comments: number) {
    if (!comments) return
    place('in the document')
    add('Comments', `${comments} comment${comments === 1 ? '' : 's'}`)
  }

  /** The Microsoft accounts, often email addresses, of people who commented. */
  async function addAccounts(part: string) {
    for (const tag of tags(await xml(part))) {
      const account = attribute(tag.attributes, 'userId')
      if (account) text += account + '\n'
    }
  }

  async function readPowerPoint() {
    const number = (name: string) => Number(/(\d+)\.xml$/.exec(name)?.[1])
    const inOrder = (pattern: RegExp) => named(pattern).sort((a, b) => number(a) - number(b))
    // Slides are named by when they were made, so look up the order they're shown in.
    const order = new Map<string, number>()
    const targets = new Map<string, string>()
    for (const { name, attributes } of tags(await xml('ppt/_rels/presentation.xml.rels'))) {
      if (name === 'Relationship') targets.set(attribute(attributes, 'Id'), `ppt/${attribute(attributes, 'Target').replace(/^\/ppt\//, '')}`)
    }
    for (const { name, attributes } of tags(await xml('ppt/presentation.xml'))) {
      if (name === 'sldId') order.set(targets.get(/\br:id="([^"]*)"/.exec(attributes)?.[1] ?? '') ?? '', order.size + 1)
    }
    for (const file of inOrder(/^ppt\/slides\/slide\d+\.xml$/)) {
      const shown = order.get(file) ?? number(file)
      const source = await xml(file)
      place(`on slide ${shown}`)
      if (/<p:sld\b[^>]*\sshow="(?:0|false)"/.test(source)) add('Hidden slide', `Slide ${shown}`)
      addWord(source)
      const notesFile = /Target="\.\.\/(notesSlides\/[^"]+)"/.exec(await xml(file.replace('slides/', 'slides/_rels/') + '.rels'))?.[1]
      if (notesFile) {
        place(`in the notes of slide ${shown}`)
        addWord(await xml(`ppt/${notesFile}`))
      }
    }
    if (named(/^ppt\/notesSlides\/.*\.xml$/).length) notes.push('It has speaker notes, which anyone with the file can read.')
    for (const file of named(/^ppt\/(?:slideMasters|slideLayouts)\/.*\.xml$/)) {
      place('in the slide design')
      addWord(await xml(file))
    }
    let comments = 0
    for (const file of named(POWERPOINT_COMMENTS)) {
      const source = await xml(file)
      place('in a comment')
      addAll(textOf(source, 'text', 't'))
      comments += source.match(/<p\d*:cm\s/g)?.length ?? 0
    }
    addCommentCount(comments)
    for (const file of named(/^ppt\/(?:commentAuthors|authors)\.xml$/)) {
      place('on comments')
      for (const { name, attributes } of tags(await xml(file))) if (/^(?:cmAuthor|author)$/.test(name)) add('Author name', attribute(attributes, 'name'))
      await addAccounts(file)
    }
  }

  async function readExcel() {
    const workbook = await xml('xl/workbook.xml')
    const targets = new Map<string, string>()
    for (const { name, attributes } of tags(await xml('xl/_rels/workbook.xml.rels'))) {
      if (name === 'Relationship') targets.set(attribute(attributes, 'Id'), attribute(attributes, 'Target').replace(/^\/xl\/|^\//, ''))
    }

    const shared: string[] = []
    let phonetic = false
    let inText = false
    for (const { name, closes, attributes, text: raw } of tags(await xml('xl/sharedStrings.xml'))) {
      if (name === 'si' && !closes) shared.push('')
      else if (name === 'rPh') phonetic = !closes
      else if (name === 't') inText = !closes && !attributes.endsWith('/')
      else if (!name && inText && !phonetic) shared[shared.length - 1] += unescape(raw)
    }

    place('in the file details')
    for (const { name, attributes } of tags(workbook)) if (name === 'absPath') add('Folder on your computer', attribute(attributes, 'url'))
    for (const { name, attributes } of tags(workbook)) {
      if (name !== 'sheet') continue
      const sheet = attribute(attributes, 'name')
      const target = targets.get(attribute(attributes, 'id'))
      if (attribute(attributes, 'state').toLowerCase().includes('hidden')) {
        place('in the workbook')
        add('Hidden sheet', sheet)
      } else {
        place('as a sheet name')
        text += sheet + '\n'
      }
      if (target) addSheet(await xml(`xl/${target}`), sheet, shared)
    }

    let comments = 0
    for (const file of named(EXCEL_COMMENTS)) {
      const source = await xml(file)
      place('in a comment')
      addAll(textOf(source, 'text'))
      for (const person of textOf(source, 'author')) if (!person.startsWith('tc=')) add('Author name', person)
      comments += source.match(/<comment\s/g)?.length ?? 0
    }
    addCommentCount(comments)
    if (named(PIVOT_RECORDS).length) notes.push('It has a pivot table, which keeps its own hidden copy of the data.')
    for (const file of named(/^xl\/persons\/.*\.xml$/)) {
      place('on comments')
      for (const tag of tags(await xml(file))) add('Author name', attribute(tag.attributes, 'displayName'))
      await addAccounts(file)
    }
    for (const file of named(/^xl\/drawings\/drawing\d*\.xml$/)) {
      place('in a text box')
      addAll(textOf(await xml(file), 't'))
    }
    for (const [pattern, name] of [
      [/^xl\/connections\.xml$/, 'in a data connection'],
      [/^xl\/pivotCache\/.*\.xml$/, 'in saved pivot table data'],
    ] as const) {
      for (const file of named(pattern)) {
        place(name)
        for (const { attributes } of tags(await xml(file))) {
          add('Author name', attribute(attributes, 'refreshedBy'))
          for (const key of ['connection', 'command', 'v']) {
            const value = attribute(attributes, key)
            if (value) text += `${key}="${value}"\n`
          }
        }
      }
    }
  }

  function addSheet(source: string, sheet: string, shared: string[]) {
    const rows: Cell[][] = []
    const formulas: string[] = []
    const hiddenColumns: string[] = []
    let hiddenRows = 0
    let type = ''
    let column = 0
    let value = ''
    let formula = ''
    let inside = ''
    for (const { name, closes, attributes, text: raw } of tags(source)) {
      if (!name) {
        if (inside === 'f') formula += raw
        else if (inside) value += raw
      } else if (name === 'v' || name === 't' || name === 'f') inside = closes || attributes.endsWith('/') ? '' : name
      else if (name === 'col' && isOn(attribute(attributes, 'hidden'))) {
        const [from, to] = [attribute(attributes, 'min'), attribute(attributes, 'max')].map((n) => columnName(Number(n) - 1))
        hiddenColumns.push(from === to ? from : `${from} to ${to}`)
      } else if (name === 'row') {
        if (closes) text += '\n'
        else if (!attributes.endsWith('/')) {
          if (isOn(attribute(attributes, 'hidden'))) hiddenRows++
          rows.push([])
          place(`on sheet “${sheet}”, row ${attribute(attributes, 'r') || rows.length}`)
        }
      } else if (name === 'c' && !closes) {
        type = attribute(attributes, 't')
        column = columnIndex(attribute(attributes, 'r')) ?? rows.at(-1)?.length ?? 0
        value = formula = ''
      } else if (name === 'c') {
        const shown = type === 's' ? (shared[Number(value)] ?? '') : wholeNumber(unescape(value))
        if (shown) {
          rows.at(-1)?.push({ start: text.length, end: text.length + shown.length, column })
          text += shown + '\t'
        }
        if (formula) formulas.push(unescape(formula))
      }
    }
    flagLabeled(rows)
    if (formulas.length) {
      place(`in a formula on sheet “${sheet}”`)
      addAll(formulas)
    }
    if (hiddenRows || hiddenColumns.length) place(`on sheet “${sheet}”`)
    if (hiddenRows) add('Hidden rows', `${hiddenRows} hidden row${hiddenRows === 1 ? '' : 's'}`)
    if (hiddenColumns.length) add('Hidden columns', `Column ${hiddenColumns.join(', ')}`)
  }
}

function labelKind(value: string): 'secret' | 'phone' | null {
  if (value.length > 40) return null
  if (/(?:^|[ _-])(?:password|passwd|passcode|passphrase|pass|pwd|pin|secret|token|(?:api|access|private|secret)[ _-]?key)(?: ?(?:code|no|number))?\.? ?[:=]?$/i.test(value)) return 'secret'
  if (/(?:^|[ _-])(?:phone|mobile|cell|cellphone|tel|telephone|contact|fax|whatsapp)(?: ?(?:no|number|num|#))?\.? ?:?$/i.test(value)) return 'phone'
  return null
}

function columnIndex(ref: string) {
  const letters = /^[A-Z]+/.exec(ref)?.[0]
  return letters ? [...letters].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1 : undefined
}

function columnName(index: number) {
  let name = ''
  for (let n = index + 1; n > 0; n = Math.floor((n - 1) / 26)) name = String.fromCharCode(65 + ((n - 1) % 26)) + name
  return name
}

/** Excel saves long numbers as 9.171234567E9. */
const wholeNumber = (value: string) => (/^\d(?:\.\d+)?E\+?\d{1,2}$/.test(value) ? BigInt(Math.round(Number(value))).toString() : value)

function safeDecode(link: string) {
  try {
    return decodeURI(link)
  } catch {
    return link
  }
}
