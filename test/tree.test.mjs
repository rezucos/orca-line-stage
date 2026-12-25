import { test } from 'node:test'
import assert from 'node:assert/strict'
import { buildTree } from '../panel/tree.mjs'

/** A tree as short text: "name(count)[content]". */
function print(folder) {
  const folders = folder.folders.map((child) => `${child.name}(${child.fileCount})[${print(child)}]`)
  return [...folders, ...folder.files.map((file) => file.name)].join(' ')
}
const treeOf = (...paths) => buildTree(paths.map((path) => ({ path })))

test('puts files into sorted folders, folders first', () => {
  assert.equal(print(treeOf('b.txt', 'src/z.js', 'a.txt', 'src/a.js', 'docs/x.md')), 'docs(1)[x.md] src(2)[a.js z.js] a.txt b.txt')
})

test('joins a folder with its only child', () => {
  const tree = treeOf('src/lib/deep/x.js', 'src/lib/deep/y.js')
  assert.equal(print(tree), 'src/lib/deep(2)[x.js y.js]')
  assert.equal(tree.folders[0].path, 'src/lib/deep')
})

test('does not join a folder that has something else', () => {
  assert.equal(print(treeOf('src/lib/x.js', 'src/a.js')), 'src(2)[lib(1)[x.js] a.js]')
  assert.equal(print(treeOf('src/lib/x.js', 'src/app/y.js')), 'src(2)[app(1)[y.js] lib(1)[x.js]]')
})

test('the top folder has no name and counts all files', () => {
  const { name, path, fileCount } = treeOf('a.txt', 'src/b.txt')
  assert.deepEqual({ name, path, fileCount }, { name: '', path: '', fileCount: 2 })
})

test('shows a nested repository as a file', () => {
  assert.equal(print(treeOf('nested/')), 'nested')
})
