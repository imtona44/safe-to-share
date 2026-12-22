import assert from 'node:assert/strict'
import { test } from 'node:test'
import { privateWords, rulesFor, scan, scanPicture } from './scan.ts'
import { hide } from './test-helpers.ts'

const rules = (list: string) => [...rulesFor('a.txt'), ...privateWords(list)]
const found = (list: string, text: string) => scan(text, rules(list)).map((f) => text.slice(f.start, f.end))

test('finds private words in any case, and however they are joined', () => {
  assert.deepEqual(found('Project Falcon\nAna', 'PROJECT falcon, project_falcon, project-falcon, ProjectFalcon, project\nfalcon. Ana!'), [
    'PROJECT falcon', 'project_falcon', 'project-falcon', 'ProjectFalcon', 'project\nfalcon', 'Ana',
  ])
  assert.deepEqual(found('Falcon', 'falcon_key = 1; the falcon’s nest'), ['falcon', 'falcon'])
})

test('does not match inside longer words', () => {
  assert.deepEqual(found('Ana', 'banana analysis Anaïs ana1'), [])
})

test('handles symbols, accents and other alphabets', () => {
  assert.deepEqual(found('C++ (core)\nPeña\n田中', 'the c++ (core) team, PEÑA, 田中 さん'), ['c++ (core)', 'PEÑA', '田中'])
})

test('ignores blank lines and single letters', () => {
  assert.deepEqual(privateWords(' \n\na\n'), [])
})

test('leaves nothing behind when a word overlaps something else', () => {
  const text = 'mail ana ana@acme.io now, key AKIA' + 'ABCDEFGH12345678'
  assert.equal(hide(text, scan(text, rules('ana ana'))), 'mail [HIDDEN] now, key [HIDDEN]')
  assert.equal(hide('ask ana@acme.io', scan('ask ana@acme.io', rules('Ana'))), 'ask [HIDDEN]')
})

test('works in pictures', () => {
  assert.equal(scanPicture('Hello Falcon', privateWords('falcon'))[0].label, 'Private word')
})
