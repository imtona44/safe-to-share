import assert from 'node:assert/strict'
import { test } from 'node:test'
import { decodeText, scan, scanPicture } from './scan.ts'
import { hide } from './test-helpers.ts'

// Fake secrets are assembled here so repo secret scanners don't flag this file.
const x = (n: number) => 'aB3dE6gH9k'.repeat(10).slice(0, n)
const values = (text: string) => scan(text).map((f) => text.slice(f.start, f.end))

const secrets: Record<string, string> = {
  'AWS access key': 'AKIA' + 'ABCDEFGH12345678',
  'GitHub token': 'ghp_' + x(36),
  'GitHub fine-grained token': 'github_pat_' + x(40),
  'GitLab token': 'glpat-' + x(20),
  'Stripe key': 'sk_live_' + x(24),
  'Slack token': 'xoxb-' + '1234567890-' + x(20),
  'Google API key': 'AIza' + x(35),
  'AI provider key': 'sk-ant-' + x(40),
  'npm token': 'npm_' + x(36),
  JWT: ['eyJ' + x(20), 'eyJ' + x(20), x(30)].join('.'),
}

for (const [name, secret] of Object.entries(secrets)) {
  test(`finds and removes: ${name}`, () => {
    const text = `before ${secret} after`
    assert.deepEqual(values(text), [secret])
    assert.equal(hide(text, scan(text)), 'before [HIDDEN] after')
  })
}

test('finds private keys, including ones cut off before the end', () => {
  const begin = '-----BEGIN RSA ' + 'PRIVATE KEY-----'
  const end = '-----END RSA ' + 'PRIVATE KEY-----'
  const whole = `${begin}\nabc\ndef\n${end}`
  assert.deepEqual(values(`a\n${whole}\nb`), [whole])
  assert.deepEqual(values(`a\n${begin}\nabc`), [`${begin}\nabc`])
})

test('redacts only the password in a connection URL', () => {
  const text = 'postgres://app:p@ss,w0rd!@db.internal.com:5432/main'
  assert.equal(hide(text, scan(text)), 'postgres://app:[HIDDEN]@db.internal.com:5432/main')
})

test('redacts whole .env values', () => {
  for (const [line, value] of [
    ['DB_PASSWORD=hunter,two;x', 'hunter,two;x'],
    ["DB_PASSWORD=it'sfine", "it'sfine"],
    ['DB_PASSWORD=three word phrase # note', 'three word phrase'],
    ['export API_KEY="quoted value"', 'quoted value'],
    ['DB_PASSWORD=12345678', '12345678'],
    ['DB_PASSWORD=$ecretish', '$ecretish'],
  ]) {
    assert.deepEqual(values(`A=1\r\n${line}\r\nB=2`), [value], line)
  }
})

test('finds secrets in JSON, code and headers', () => {
  assert.deepEqual(values('{"apiKey": "correct horse"}'), ['correct horse'])
  assert.deepEqual(values(`const dbPassword = 'let me in'`), ['let me in'])
  assert.deepEqual(values('client_secret: abcd1234efgh'), ['abcd1234efgh'])
  assert.deepEqual(values('Authorization: Bearer ' + x(24)), [x(24)])
})

test('finds emails', () => {
  assert.deepEqual(values('Ask ana.b+work@mail.acme.io.'), ['ana.b+work@mail.acme.io'])
})

test('ignores ordinary text', () => {
  for (const text of [
    'commit 3f786850e387550fdab836ed7e6dc881de23001b',
    'id: 123e4567-e89b-12d3-a456-426614174000',
    'password: string',
    'const token = getToken(user1)',
    'const token = process.env.API_TOKEN_2',
    'max_tokens: 4096',
    'TOKEN_EXPIRY=3600',
    'API_KEY=your-api-key-here',
    'API_KEY=${API_KEY_2}',
    'API_KEY=$OTHER_KEY_2',
    'API_KEY=<paste key here>',
    'API_KEY=',
    'someone@example.com',
    'git@github.com:a/b.git',
    'logo@2x.png',
    'Reset your password and try again.',
  ]) {
    assert.deepEqual(values(text), [], text)
  }
})

test('overlapping matches become one, with nothing left behind', () => {
  const text = 'API_KEY=' + secrets['Stripe key'] + '-suffix'
  assert.equal(hide(text, scan(text)), 'API_KEY=[HIDDEN]')
  assert.equal(scan(text)[0].confidence, 'high')
})

test('nothing is left once everything found is hidden', () => {
  const text = Object.values(secrets).join('\n') + '\nana@acme.io\nDB_PASSWORD=hunter22\n'
  assert.deepEqual(scan(hide(text, scan(text)).replaceAll('[HIDDEN]', '')), [])
})

/** Processor time, not clock time, so a busy computer can't make a test fail. */
const secondsSince = (start: NodeJS.CpuUsage) => process.cpuUsage(start).user / 1e6

test('stays fast on large awkward input', () => {
  const started = process.cpuUsage()
  for (const piece of ['1', '1 ', '+1', '(0', '0917 ', 'phone: 1', 'password="', 'pass', '<password ', '"password', 'password: a', 'set', 'a', 'a.', 'eyJ', 'password', '-----BEGIN PRIVATE KEY-----', 'a://a:']) {
    scan(piece.repeat(Math.ceil(1_000_000 / piece.length)))
  }
  assert.ok(secondsSince(started) < 10)
})

test('decodes UTF-8, UTF-16 and Windows-1252, and refuses binary files', () => {
  assert.equal(decodeText(new TextEncoder().encode('héllo')), 'héllo')
  assert.equal(decodeText(new Uint8Array([0xff, 0xfe, 0x68, 0, 0x69, 0])), 'hi')
  assert.equal(decodeText(new Uint8Array([0x68, 0xe9])), 'hé')
  assert.equal(decodeText(new Uint8Array([0x89, 0x50, 0, 1])), null)
  assert.equal(decodeText(new TextEncoder().encode('%PDF-1.7')), null)
})

test('finds unlabeled repeats of a secret', () => {
  const text = 'DB_PASSWORD=hunter-22\nlogin failed for hunter-22, retrying (hunter-22)\n'
  const found = scan(text)
  assert.deepEqual(found.map((f) => f.label), ['Secret setting', 'Repeated secret', 'Repeated secret'])
  assert.ok(!hide(text, found).includes('hunter-22'))
})

test('does not treat common words or parts of words as repeats', () => {
  assert.equal(scan('postgres://postgres:postgres@db:5432/postgres').length, 1)
  assert.equal(scan('PASSWORD=abc123\nxabc123 abc1234').length, 1)
})

test('stays fast with many distinct secrets', () => {
  const lines = Array.from({ length: 20_000 }, (_, i) => `API_KEY=value-${i}-abcdef some log text`)
  const started = process.cpuUsage()
  scan(lines.join('\n'))
  assert.ok(secondsSince(started) < 5)
})

test('finds keys in pictures even when their separators are misread', () => {
  for (const key of ['sk_live f4K3n@tAr3alK3y9zZq2', 'sk_ live_ f4K3n0tAr3alK3y9', 'ghp aB3dE6gHOkLmN2pQ5rS8tU', 'xoxb 1234567890-aB3dE6']) {
    const text = `KEY=${key}\n`
    assert.deepEqual(scanPicture(text).map((f) => text.slice(f.start, f.end)), [key])
  }
  for (const text of ['npm install react18', 'the task live 24 hours', 'eyJ', 'sk test page']) {
    assert.deepEqual(scanPicture(text), [], text)
  }
})
