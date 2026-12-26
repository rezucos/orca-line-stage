import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { committedFiles } from '../src/commits.mjs'
import { applyLines, fileDiff } from '../src/diff.mjs'
import { git } from '../src/git.mjs'

const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`).join('\n') + '\n'

let top // folder with everything a test makes
let dir // a clone with the branch "work", which began from origin/main

beforeEach(async () => {
  top = mkdtempSync(join(tmpdir(), 'line-stage-'))
  dir = join(top, 'clone')
  await git(top, ['init', '-q', '-b', 'main', 'server'])
  await commit({ 'a.txt': TEN, 'b.txt': 'b\n' }, join(top, 'server'))
  await git(top, ['clone', '-q', 'server', 'clone'])
  await git(dir, ['switch', '-q', '-c', 'work', '--track', 'origin/main'])
})
afterEach(() => rmSync(top, { recursive: true }))

async function commit(files, root = dir) {
  for (const [path, text] of Object.entries(files)) writeFileSync(join(root, path), text)
  await git(root, ['add', '-A'])
  await git(root, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'change'])
}
const push = () => git(dir, ['push', '-q', 'origin', 'work'])

/** The files in short: ['M a.txt']. */
async function local(root = dir) {
  const { files } = await committedFiles(root)
  return files.map((file) => `${file.status} ${file.path}`)
}

test('a commit is local until it is pushed', async () => {
  assert.deepEqual(await local(), [])
  await commit({ 'a.txt': TEN + 'more\n', 'new.txt': 'new\n' })
  assert.deepEqual(await committedFiles(dir), {
    count: 2,
    files: [
      { path: 'a.txt', status: 'M', added: 1, removed: 0 },
      { path: 'new.txt', status: 'A', added: 1, removed: 0 },
    ],
  })

  await push()
  assert.deepEqual(await local(), [])
  await commit({ 'b.txt': 'B\n' })
  assert.deepEqual(await local(), ['M b.txt'])
})

test('the main branch has only what is not pushed', async () => {
  await git(dir, ['switch', '-q', 'main'])
  await commit({ 'b.txt': 'B\n' })
  assert.deepEqual(await local(), ['M b.txt'])
})

test('a branch is compared with the base Orca remembers', async () => {
  await commit({ 'release.txt': 'r\n' })
  await git(dir, ['push', '-q', 'origin', 'work:release'])
  await git(dir, ['switch', '-q', '-c', 'fix'])
  await commit({ 'fix.txt': 'f\n' })
  assert.deepEqual(await local(), ['A fix.txt', 'A release.txt'])
  await git(dir, ['config', 'branch.fix.base', 'origin/release'])
  assert.deepEqual(await local(), ['A fix.txt'])
  await git(dir, ['config', 'branch.fix.base', 'origin/deleted'])
  assert.deepEqual(await local(), ['A fix.txt', 'A release.txt'])

  await git(dir, ['remote', 'set-head', 'origin', 'release']) // now it is the main branch of the server
  assert.deepEqual(await local(), ['A fix.txt'])
})

test('a branch can have another name on the server, and another server', async () => {
  await commit({ 'one.txt': '1\n' })
  await git(dir, ['push', '-q', '-u', 'origin', 'work:people/work'])
  await commit({ 'two.txt': '2\n' })
  const expected = ['A two.txt']
  assert.deepEqual(await local(), expected)

  await git(top, ['init', '-q', '--bare', 'fork'])
  await git(dir, ['remote', 'add', 'fork', join(top, 'fork')])
  await git(dir, ['push', '-q', 'fork', 'work~1:refs/heads/work'])
  await git(dir, ['config', 'branch.work.remote', 'fork'])
  await git(dir, ['config', 'branch.work.merge', 'refs/heads/work'])
  await git(dir, ['update-ref', 'refs/remotes/origin/work', 'refs/remotes/origin/main']) // an old one
  assert.deepEqual(await local(), expected)
})

test('finds the main branch without the note about it', async () => {
  await commit({ 'b.txt': 'B\n' })
  await git(dir, ['remote', 'set-head', 'origin', '--delete'])
  await git(dir, ['branch', '-q', '--unset-upstream'])
  assert.deepEqual(await local(), ['M b.txt'])
  await git(dir, ['update-ref', 'refs/remotes/origin/master', 'refs/remotes/origin/main'])
  await git(dir, ['update-ref', '-d', 'refs/remotes/origin/main'])
  assert.deepEqual(await local(), ['M b.txt'])
  await git(dir, ['update-ref', '-d', 'refs/remotes/origin/master'])
  assert.deepEqual(await local(), []) // nothing on a server to compare with
  await push()
  await commit({ 'b.txt': 'C\n' })
  assert.deepEqual(await local(), ['M b.txt']) // the base is not known
})

test('works for a detached HEAD, without commits and without a server', async () => {
  await commit({ 'b.txt': 'B\n' })
  await git(dir, ['switch', '-q', '--detach'])
  assert.deepEqual(await local(), ['M b.txt'])
  await git(top, ['init', '-q', 'empty'])
  assert.deepEqual(await local(join(top, 'empty')), [])
  await commit({ 'x.txt': 'x\n' }, join(top, 'empty'))
  assert.deepEqual(await local(join(top, 'empty')), [])
})

const IDENTITY = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid']

test('after a rebase the whole branch is local', async () => {
  await commit({ 'mine.txt': 'm\n' })
  await push()
  await commit({ 'theirs.txt': 't\n' }, join(top, 'server'))
  await git(dir, ['fetch', '-q'])
  await git(dir, [...IDENTITY, 'rebase', '-q', 'origin/main'])
  assert.deepEqual(await local(), ['A mine.txt'])
})

test('after a rebase the diff has only our lines', async () => {
  await commit({ 'a.txt': TEN + 'mine\n' })
  await push()
  await commit({ 'a.txt': 'theirs\n' + TEN }, join(top, 'server'))
  await git(dir, ['fetch', '-q'])
  assert.deepEqual(await local(), []) // the server went ahead, nothing of it is ours
  await git(dir, [...IDENTITY, 'rebase', '-q', 'origin/main'])
  const { lines } = await fileDiff(dir, 'a.txt', 'committed')
  assert.deepEqual(lines.filter((line) => line[0] !== ' '), ['+mine'])
})

test('a branch that was never pushed is compared with the place where it began', async () => {
  await commit({ 'mine.txt': 'm\n' })
  await git(dir, ['branch', '-q', '--unset-upstream'])
  await commit({ 'theirs.txt': 't\n' }, join(top, 'server'))
  await git(dir, ['fetch', '-q'])
  assert.deepEqual(await local(), ['A mine.txt'])
})

test('a commit that takes back a pushed one is local too', async () => {
  await commit({ 'b.txt': 'B\n' })
  await push()
  await commit({ 'b.txt': 'b\n' })
  assert.deepEqual(await local(), ['M b.txt'])
})

test('files that came with a merge of the base are not ours', async () => {
  await commit({ 'mine.txt': 'm\n' })
  await push()
  await commit({ 'theirs.txt': 't\n' }, join(top, 'server'))
  await git(dir, ['fetch', '-q'])
  await git(dir, [...IDENTITY, 'merge', '-q', '--no-edit', 'origin/main'])
  assert.deepEqual(await local(), [])
  await commit({ 'last.txt': 'l\n' })
  assert.deepEqual(await local(), ['A last.txt'])
})

test('shows what the commits have changed in a file, whatever is on the disk', async () => {
  await commit({ 'b.txt': 'pushed\n' })
  await push()
  await commit({ 'b.txt': 'local\n' })
  writeFileSync(join(dir, 'b.txt'), 'disk\n')
  const lines = async (side, path = 'b.txt') => (await fileDiff(dir, path, side)).lines
  assert.deepEqual(await lines('committed'), ['-pushed', '+local'])
  assert.deepEqual(await lines('unstaged'), ['-local', '+disk'])

  const { version } = await fileDiff(dir, 'b.txt', 'committed')
  await assert.rejects(applyLines(dir, 'b.txt', 'committed', [0, 1], version), { code: 'committed', message: /committed already/ })

  await push() // the tab is still open
  await git(dir, ['add', 'b.txt'])
  writeFileSync(join(dir, 'b.txt'), 'disk again\n')
  assert.deepEqual(await lines('committed'), [' local'])
  assert.deepEqual(await lines('committed', 'no-such.txt'), [])
})

test('a renamed file and an image in a commit', async () => {
  const png = (text) => Buffer.from('\x89PNG\0' + text, 'latin1')
  await commit({ 'logo.png': png('one') })
  await push()
  renameSync(join(dir, 'a.txt'), join(dir, 'c.txt'))
  await commit({ 'c.txt': TEN + 'more\n', 'logo.png': png('two') })

  const { files } = await committedFiles(dir)
  assert.deepEqual(files, [
    { path: 'c.txt', status: 'R', from: 'a.txt', added: 1, removed: 0 },
    { path: 'logo.png', status: 'M' },
  ])
  writeFileSync(join(dir, 'c.txt'), 'something else\n') // the disk does not matter
  const renamed = await fileDiff(dir, 'c.txt', 'committed', 'a.txt')
  assert.deepEqual([renamed.renamedFrom, renamed.lines.length, renamed.lines.at(-1)], ['a.txt', 11, '+more'])
  for (const wrong of ['b.txt', 'no-such.txt']) {
    assert.equal((await fileDiff(dir, 'c.txt', 'committed', wrong)).renamedFrom, undefined)
  }
  assert.equal((await fileDiff(dir, 'b.txt', 'committed', 'a.txt')).renamedFrom, undefined)

  const { images } = await fileDiff(dir, 'logo.png', 'committed')
  const address = (text) => `data:image/png;base64,${png(text).toString('base64')}`
  assert.deepEqual(images, { before: address('one'), after: address('two') })
})

test('a very long list is cut, but counted', async () => {
  mkdirSync(join(dir, 'many'))
  await commit(Object.fromEntries(Array.from({ length: 2001 }, (_, i) => [`many/${i}.txt`, `${i}\n`])))
  const { files, count } = await committedFiles(dir)
  assert.deepEqual([files.length, count], [2000, 2001])
})
