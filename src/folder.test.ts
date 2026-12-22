import assert from 'node:assert/strict'
import { test } from 'node:test'
import { groupItems, pathOf, pickFiles } from './folder.ts'

const at = (webkitRelativePath: string) => ({ name: webkitRelativePath.split('/').at(-1)!, webkitRelativePath })

test('skips packages and Git data, keeps dotfiles, and puts slow files last', () => {
  const { files, skipped } = pickFiles(
    ['app/a.png', 'app/b.pdf', 'app/web/node_modules/x/i.js', 'app/.git/config', 'app/z.py', 'app/.env'].map(at),
  )
  assert.deepEqual(files.map(pathOf), ['.env', 'z.py', 'b.pdf', 'a.png'])
  assert.deepEqual(skipped, ['.git', 'node_modules'])
})

test('a chosen folder is never skipped for its own name', () => {
  assert.equal(pickFiles([at('venv/a.py')]).files.length, 1)
})

test('loose files use their name', () => assert.equal(pathOf({ name: 'a.py', webkitRelativePath: '' }), 'a.py'))

test('groups what is the same in several files, by its whole value', () => {
  const item = (label: string, whole: string) => ({ label, whole })
  const long = 'x'.repeat(100)
  const files = [
    { name: 'a', items: [item('Key', long + '1'), item('Email', 'only@a.io')] },
    { name: 'b', items: [item('Key', long + '1'), item('Key', long + '1')] },
    { name: 'c', items: [item('Key', long + '2'), item('Word', 'only@a.io')] },
  ]
  const { shared, rest } = groupItems(files)
  assert.deepEqual(shared.map((g) => [g.item.whole.at(-1), g.files.size, g.spots.length]), [['1', 2, 3]])
  assert.deepEqual(rest.map((r) => [r.result.name, r.items.length]), [['a', 1], ['c', 2]])
})
