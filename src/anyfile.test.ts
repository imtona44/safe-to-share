import assert from 'node:assert/strict'
import { test } from 'node:test'
import { gzipSync } from 'node:zlib'
import { lockedArchive, unpack } from './archive.ts'
import { rulesFor, scan } from './scan.ts'
import { LOCATION_RULE, readableText } from './strings.ts'

const bytes = (text: string) => new Uint8Array(Buffer.from(text, 'latin1'))
const wide = (text: string) => [...text].join('\0') + '\0'
const read = (data: Uint8Array<ArrayBuffer>) => readableText(new Blob([data]), () => {}, () => false)

test('finds readable text in any file, one or two bytes a letter', async () => {
  const { text, complete } = await read(bytes(`\x00\x01MZ\x90plain ana@acme.io\x00\x02${wide('wide sam@acme.io')}\xff\xfeabc`))
  assert.equal(text, 'plain ana@acme.io\nwide sam@acme.io\n')
  assert.ok(complete)
})

test('text across the edge of a piece is found whole', async () => {
  const data = new Uint8Array(4 * 1024 * 1024 + 100)
  data.set(bytes('mail kim@acme.io now'), 4 * 1024 * 1024 - 8)
  const { text } = await read(data)
  assert.ok(text.includes('mail kim@acme.io now'))
})

test('finds where a phone video was filmed', () => {
  const text = 'xyz\n+14.5995+120.9842/\n-33.8570+151.2111+010.0/\n+1.50+2.25'
  const rules = [...rulesFor(''), LOCATION_RULE]
  assert.deepEqual(scan(text, rules).map((f) => `${f.label} ${text.slice(f.start, f.end)}`), ['Location +14.5995+120.9842', 'Location -33.8570+151.2111'])
})

function tar(files: Record<string, string>) {
  const parts: Buffer[] = []
  for (const [name, content] of Object.entries(files)) {
    const head = Buffer.alloc(512)
    head.write(name, 0); head.write(content.length.toString(8).padStart(11, '0'), 124); head.write('0', 156); head.write('ustar', 257)
    parts.push(head, Buffer.concat([Buffer.from(content), Buffer.alloc((512 - (content.length % 512)) % 512)]))
  }
  return Buffer.concat([...parts, Buffer.alloc(1024)])
}
const list = async (data: Buffer | Uint8Array, name: string) =>
  (await unpack(new Uint8Array(data), name))?.map((f) => [f.path, Buffer.from(f.bytes).toString('latin1')]) ?? null

test('opens gzip and tar files', async () => {
  assert.deepEqual(await list(gzipSync('hello'), 'app.log.gz'), [['app.log', 'hello']])
  assert.deepEqual(await list(gzipSync(tar({ 'a/b.txt': 'one', 'c.txt': '' })), 'x.tgz'), [['a/b.txt', 'one'], ['c.txt', '']])
  assert.equal(await list(Buffer.from('just text'), 'a.txt'), null)
})

test('splits an email into its parts and decodes them', async () => {
  const mail = [
    'From: ana@acme.io', 'Subject: hi', 'Content-Type: multipart/mixed;', ' boundary="B1"', '', 'ignored',
    '--B1', 'Content-Type: multipart/alternative; boundary=B2', '',
    '--B2', 'Content-Type: text/plain', 'Content-Transfer-Encoding: quoted-printable', '', 'pass=77ord: hun=', 'ter22', '--B2--',
    '--B1', 'Content-Type: text/csv; name="staff.csv"', 'Content-Transfer-Encoding: base64', '', btoa('sam@acme.io'), '--B1--', '',
  ].join('\r\n')
  const files = (await list(Buffer.from(mail), 'a.eml'))!
  assert.deepEqual(files.map(([path]) => path), ['headers.txt', 'message 1.txt', 'staff.csv'])
  assert.equal(files[1][1].trim(), 'password: hunter22')
  assert.equal(files[2][1], 'sam@acme.io')
})

test('names archives it cannot open', () => {
  assert.equal(lockedArchive(bytes('7z\xbc\xaf\x27\x1c')), '7z')
  assert.equal(lockedArchive(bytes('Rar!\x1a\x07\x00')), 'RAR')
  assert.equal(lockedArchive(bytes('plain text')), null)
})
