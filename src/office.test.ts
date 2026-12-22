import assert from 'node:assert/strict'
import { test } from 'node:test'
import { crc32, deflateRawSync } from 'node:zlib'
import { isOffice, scanOffice } from './office.ts'
import { openZip } from './zip.ts'

function zip(files: Record<string, string>) {
  const parts: Buffer[] = []
  const list: Buffer[] = []
  let at = 0
  for (const [name, content] of Object.entries(files)) {
    const data = deflateRawSync(content)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0); head.writeUInt16LE(8, 8); head.writeUInt32LE(crc32(content), 14)
    head.writeUInt32LE(data.length, 18); head.writeUInt32LE(content.length, 22); head.writeUInt16LE(name.length, 26)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0); entry.writeUInt16LE(8, 10); entry.writeUInt32LE(data.length, 20)
    entry.writeUInt16LE(name.length, 28); entry.writeUInt32LE(at, 42)
    parts.push(head, Buffer.from(name), data)
    list.push(entry, Buffer.from(name))
    at += 30 + name.length + data.length
  }
  const directory = Buffer.concat(list)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10)
  end.writeUInt32LE(directory.length, 12); end.writeUInt32LE(at, 16)
  return new Uint8Array(Buffer.concat([...parts, directory, end]))
}

async function found(files: Record<string, string>) {
  const report = await scanOffice(openZip(zip(files))!, [], async () => null, () => false)
  const where = (at: number) => report.places.findLast((p) => p.start <= at)!.name
  return report.findings.map((f) => `${f.label} ${where(f.start)}: ${report.text.slice(f.start, f.end)}`)
}

const run = (text: string, style = '') => `<w:r><w:rPr>${style}</w:rPr><w:t xml:space="preserve">${text}</w:t></w:r>`
const word = (body: string, more = {}) => ({ 'word/document.xml': `<w:document><w:body>${body}</w:body></w:document>`, ...more })

test('joins words that are split across Word runs', async () => {
  assert.deepEqual(await found(word(`<w:p>${run('Write to pri')}${run('ya@north')}${run('wind.dev &amp; co')}</w:p>`)), [
    'Email address in the document: priya@northwind.dev',
  ])
})

test('finds deleted and hidden Word text', async () => {
  const body = `<w:p>${run('Price ')}<w:del w:author="Sam Lee"><w:r><w:delText>was </w:delText></w:r><w:r><w:delText>900</w:delText></w:r></w:del>${run('a secret note', '<w:vanish/>')}${run(' fine', '<w:vanish w:val="0"/>')}</w:p>`
  assert.deepEqual(await found(word(body)), [
    'Deleted text in the document: was 900',
    'Hidden text in the document: a secret note',
    'Author name on comments or tracked changes: Sam Lee',
  ])
})

test('finds Word details, comments, headers and links', async () => {
  const files = word(`<w:p>${run('Hi')}</w:p>`, {
    'docProps/core.xml': '<cp:coreProperties><dc:creator>Ana Reyes</dc:creator><cp:lastModifiedBy>Ana Reyes</cp:lastModifiedBy></cp:coreProperties>',
    'docProps/app.xml': '<Properties><Company>Northwind</Company></Properties>',
    'word/header1.xml': `<w:hdr><w:p>${run('call 415-555-2671')}</w:p></w:hdr>`,
    'word/comments.xml': `<w:comments><w:comment w:id="0" w:author="Lee"><w:p>${run('password: hunter22')}</w:p></w:comment></w:comments>`,
    'word/_rels/document.xml.rels': '<Relationships><Relationship Id="r1" Target="mailto:kim@acme.io" TargetMode="External"/></Relationships>',
  })
  assert.deepEqual(await found(files), [
    'Author name in the file details: Ana Reyes',
    'Last edited by in the file details: Ana Reyes',
    'Company name in the file details: Northwind',
    'Phone number in a page header: 415-555-2671',
    'Secret setting in a comment: hunter22',
    'Author name on comments or tracked changes: Lee',
    'Comments in the document: 1 comment',
    'Email address in a link: kim@acme.io',
  ])
})

const table = (rows: string[][]) =>
  `<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc><w:p>${run(c)}</w:p></w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`

test('finds values next to or under a label in a table', async () => {
  assert.deepEqual(await found(word(table([['User', 'Password', 'Email'], ['ana', 'blue kettle', 'none'], ['lee', 'red-lamp', 'none']]))), [
    'Secret setting in the document: blue kettle',
    'Secret setting in the document: red-lamp',
  ])
  assert.deepEqual(await found(word(table([['Site', 'intranet'], ['Password', 'blue-kettle'], ['PIN', '4821'], ['Owner', 'Ana']]))), [
    'Secret setting in the document: blue-kettle',
    'Secret setting in the document: 4821',
  ])
})

test('finds Excel cells, hidden parts, formulas and connections', async () => {
  const files = {
    'xl/workbook.xml': '<workbook><sheets><sheet name="Staff" sheetId="1" r:id="rId1"/><sheet name="Pay &amp; bonus" sheetId="2" state="hidden" r:id="rId2"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': '<Relationships><Relationship Id="rId1" Target="worksheets/sheet1.xml"/><Relationship Target="/xl/worksheets/sheet2.xml" Id="rId2"/></Relationships>',
    'xl/sharedStrings.xml': '<sst><si><t>Name</t></si><si><t>Mobile</t></si><si><r><t>an</t></r><r><t>a@acme.io</t></r><rPh><t>x</t></rPh></si></sst>',
    'xl/worksheets/sheet1.xml':
      '<worksheet><cols><col min="3" max="4" hidden="1"/></cols><sheetData>' +
      '<row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c><c r="C1" t="inlineStr"><is><t>City</t></is></c></row>' +
      '<row r="2" hidden="1"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>9.171234567E9</v></c></row>' +
      '<row r="3"><c r="B3"><f>CONCAT("x","sam@acme.io")</f><v>5</v></c></row></sheetData></worksheet>',
    'xl/worksheets/sheet2.xml': '<worksheet><sheetData/></worksheet>',
    'xl/connections.xml': '<connections><connection id="1"><dbPr connection="Server=db;User=sa;Password=hunter22;"/></connection></connections>',
  }
  assert.deepEqual(await found(files), [
    'Email address on sheet “Staff”, row 2: ana@acme.io',
    'Phone number on sheet “Staff”, row 2: 9171234567',
    'Email address in a formula on sheet “Staff”: sam@acme.io',
    'Hidden rows on sheet “Staff”: 1 hidden row',
    'Hidden columns on sheet “Staff”: Column C to D',
    'Hidden sheet in the workbook: Pay & bonus',
    'Secret setting in a data connection: hunter22',
  ])
})

test('tells Office files from other files', () => {
  assert.equal(openZip(new TextEncoder().encode('PK is not a zip, just text that is long enough')), null)
  assert.equal(isOffice(openZip(zip({ 'a.txt': 'x' }))!), false)
  assert.equal(isOffice(openZip(zip(word('')))!), true)
})

test('finds data and names a pivot table keeps', async () => {
  const files = {
    'xl/workbook.xml': '<workbook><x15ac:absPath url="C:\\Users\\ana\\"/><sheets/></workbook>',
    'xl/pivotCache/pivotCacheDefinition1.xml': '<pivotCacheDefinition refreshedBy="Ana"><sharedItems><s v="a@acme.io"/></sharedItems></pivotCacheDefinition>',
  }
  assert.deepEqual(await found(files), [
    'Folder on your computer in the file details: C:\\Users\\ana\\',
    'Author name in saved pivot table data: Ana',
    'Email address in saved pivot table data: a@acme.io',
  ])
})

test('lists secrets seen in a picture inside, once', async () => {
  const source = zip(word('', { 'word/media/image1.png': 'x' }))
  const seen = { start: 10, end: 18, label: 'Secret setting', confidence: 'possible' as const }
  const { text, findings } = await scanOffice(openZip(source)!, [], async () => ({ text: 'password: hunter22', findings: [seen] }), () => false)
  assert.deepEqual(findings.map((f) => text.slice(f.start, f.end)), ['hunter22'])
})

test('finds PowerPoint slides, notes and comments', async () => {
  const slide = (text: string, show = '') => `<p:sld${show}><a:p><a:r><a:t>${text}</a:t></a:r><a:r><a:t>@acme.io</a:t></a:r></a:p></p:sld>`
  const files = {
    '[Content_Types].xml': '<Types><Override PartName="/ppt/comments/comment1.xml" ContentType="c"/></Types>',
    'ppt/presentation.xml': '<p:presentation><p:sldIdLst><p:sldId id="1" r:id="r2"/><p:sldId id="2" r:id="r1"/></p:sldIdLst></p:presentation>',
    'ppt/_rels/presentation.xml.rels': '<Relationships><Relationship Id="r1" Target="slides/slide1.xml"/><Relationship Id="r2" Target="slides/slide2.xml"/></Relationships>',
    'ppt/slides/slide1.xml': slide('ana', ' show="0"'),
    'ppt/slides/slide2.xml': slide('sam'),
    'ppt/slides/_rels/slide2.xml.rels': '<Relationships><Relationship Id="n" Target="../notesSlides/notesSlide1.xml"/><Relationship Id="c" Target="../comments/comment1.xml"/></Relationships>',
    'ppt/notesSlides/notesSlide1.xml': '<p:notes><a:p><a:r><a:t>password: hunter22</a:t></a:r></a:p></p:notes>',
    'ppt/comments/comment1.xml': '<p:cmLst><p:cm authorId="0"><p:text>call 415-555-2671</p:text></p:cm></p:cmLst>',
    'ppt/commentAuthors.xml': '<p:cmAuthorLst><p:cmAuthor id="0" name="Kim" initials="KT"/></p:cmAuthorLst>',
  }
  assert.deepEqual(await found(files), [
    'Hidden slide on slide 2: Slide 2',
    'Email address on slide 2: ana@acme.io',
    'Email address on slide 1: sam@acme.io',
    'Secret setting in the notes of slide 1: hunter22',
    'Phone number in a comment: 415-555-2671',
    'Comments in the document: 1 comment',
    'Author name on comments: Kim',
  ])
})

test('a cut-off file counts as damaged, not as clean', () => {
  const whole = zip(word(run('hello')))
  assert.throws(() => openZip(whole.slice(0, whole.length - 30)), /Damaged/)
})
