// Runs against real temporary repositories: `node --test test/*.test.mjs`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { applyLines, fileDiff } from '../src/diff.mjs'
import { git, gitBytes, stageFile, stageFolder, status, statusWithCounts, unstageFile, unstageFolder } from '../src/git.mjs'

async function repo(files) {
  const dir = mkdtempSync(join(tmpdir(), 'line-stage-'))
  await git(dir, ['init', '-q', '-b', 'main'])
  await git(dir, ['config', 'user.email', 'test@example.invalid'])
  await git(dir, ['config', 'user.name', 'test'])
  await git(dir, ['config', 'core.autocrlf', 'false'])
  for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text)
  await git(dir, ['add', '-A'])
  await git(dir, ['commit', '-q', '-m', 'init'])
  return dir
}

const indexText = (dir, path) => git(dir, ['show', `:${path}`])

/** Ids of the changed lines with these texts. */
function ids(view, ...texts) {
  return texts.map((text) => {
    const id = view.lines.indexOf(text)
    assert.notEqual(id, -1, `no line ${text}`)
    return id
  })
}

test('stages only the selected added and removed lines', async () => {
  const dir = await repo({ 'a.txt': 'one\ntwo\nthree\nfour\n' })
  writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\nFOUR\nfive\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '-two', '+TWO', '+five'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), 'one\nTWO\nthree\nfour\nfive\n')
  rmSync(dir, { recursive: true })
})

test('a removed line left out stays in the index', async () => {
  const dir = await repo({ 'a.txt': 'a\nb\nc\n' })
  writeFileSync(join(dir, 'a.txt'), 'a\nc\nd\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+d'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), 'a\nb\nc\nd\n')
  rmSync(dir, { recursive: true })
})

test('unstages only the selected lines', async () => {
  const dir = await repo({ 'a.txt': 'one\ntwo\nthree\n' })
  writeFileSync(join(dir, 'a.txt'), 'zero\none\nTWO\nthree\nfour\n')
  await stageFile(dir, 'a.txt')
  const view = await fileDiff(dir, 'a.txt', 'staged')
  await applyLines(dir, 'a.txt', 'staged', ids(view, '+zero', '-two', '+TWO'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), 'one\ntwo\nthree\nfour\n')
  rmSync(dir, { recursive: true })
})

test('stages part of a new untracked file', async () => {
  const dir = await repo({ 'keep.txt': 'x\n' })
  writeFileSync(join(dir, 'new.txt'), 'first\nsecond\nthird\n')
  const view = await fileDiff(dir, 'new.txt', 'unstaged')
  await applyLines(dir, 'new.txt', 'unstaged', ids(view, '+first', '+third'), view.version)
  assert.equal(await indexText(dir, 'new.txt'), 'first\nthird\n')
  const s = await status(dir)
  assert.deepEqual(s.staged.map((f) => f.path), ['new.txt'])
  rmSync(dir, { recursive: true })
})

test('keeps CRLF line endings', async () => {
  const dir = await repo({ 'w.txt': 'a\r\nb\r\n' })
  writeFileSync(join(dir, 'w.txt'), 'a\r\nB\r\nc\r\n')
  const view = await fileDiff(dir, 'w.txt', 'unstaged')
  await applyLines(dir, 'w.txt', 'unstaged', ids(view, '+c'), view.version)
  assert.equal(await indexText(dir, 'w.txt'), 'a\r\nb\r\nc\r\n')
  rmSync(dir, { recursive: true })
})

test('handles a file without a newline at the end', async () => {
  const dir = await repo({ 'n.txt': 'a\nb' })
  writeFileSync(join(dir, 'n.txt'), 'a\nb\nc')
  const view = await fileDiff(dir, 'n.txt', 'unstaged')
  await applyLines(dir, 'n.txt', 'unstaged', ids(view, '-b', '+b', '+c'), view.version)
  assert.equal(await indexText(dir, 'n.txt'), 'a\nb\nc')
  rmSync(dir, { recursive: true })
})

test('refuses a diff that changed after it was shown', async () => {
  const dir = await repo({ 'a.txt': 'a\n' })
  writeFileSync(join(dir, 'a.txt'), 'a\nb\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  writeFileSync(join(dir, 'a.txt'), 'a\nb\nc\n')
  await assert.rejects(
    applyLines(dir, 'a.txt', 'unstaged', ids(view, '+b'), view.version),
    (e) => e.code === 'stale_diff',
  )
  assert.equal(await indexText(dir, 'a.txt'), 'a\n')
  rmSync(dir, { recursive: true })
})

test('whole-file stage and unstage, including a new file', async () => {
  const dir = await repo({ 'a.txt': 'a\n' })
  writeFileSync(join(dir, 'b.txt'), 'b\n')
  await stageFile(dir, 'b.txt')
  assert.deepEqual((await status(dir)).staged.map((f) => f.path), ['b.txt'])
  await unstageFile(dir, 'b.txt')
  const s = await status(dir)
  assert.deepEqual(s.staged, [])
  assert.deepEqual(s.unstaged, [{ path: 'b.txt', status: '?' }])
  rmSync(dir, { recursive: true })
})

test('staging a far change keeps an earlier one unstaged', async () => {
  const base = Array.from({ length: 20 }, (_, i) => `line${i}`).join('\n') + '\n'
  const dir = await repo({ 'a.txt': base })
  const changed = base.replace('line1\n', 'line1\nadded-top\n').replace('line18\n', 'line18\nadded-bottom\n')
  writeFileSync(join(dir, 'a.txt'), changed)
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+added-bottom'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), base.replace('line18\n', 'line18\nadded-bottom\n'))
  rmSync(dir, { recursive: true })
})

/** Writes `after` over a committed `before`, applies the picked lines and returns the index text. */
async function applied(before, after, side, ...texts) {
  const dir = await repo({ 'a.txt': before })
  writeFileSync(join(dir, 'a.txt'), after)
  if (side === 'staged') await stageFile(dir, 'a.txt')
  const view = await fileDiff(dir, 'a.txt', side)
  await applyLines(dir, 'a.txt', side, ids(view, ...texts), view.version)
  const text = await indexText(dir, 'a.txt')
  rmSync(dir, { recursive: true })
  return text
}

test('a replaced line keeps its place among neighbours that stay', async () => {
  assert.equal(await applied('a\nb\n', 'A\nB\n', 'unstaged', '-a', '+A'), 'A\nb\n')
  assert.equal(await applied('a\nb\n', 'A\nB\n', 'unstaged', '-b', '+B'), 'a\nB\n')
  assert.equal(await applied('a\nb\nc\n', 'A\nB\nC\n', 'unstaged', '-a', '+A', '-c', '+C'), 'A\nb\nC\n')
  assert.equal(await applied('a\nb\n', 'A\nB\n', 'staged', '-a', '+A'), 'a\nB\n')
  assert.equal(await applied('a\nb\n', 'A\nB\n', 'staged', '-b', '+B'), 'A\nb\n')
})

test('one added line of a replaced block goes after the old line it follows', async () => {
  assert.equal(await applied('a\n', 'A\nnew\n', 'unstaged', '+new'), 'a\nnew\n')
})

test('partial changes at the end of a file without a newline', async () => {
  assert.equal(await applied('a\nb', 'a\nb\nc', 'unstaged', '+c'), 'a\nb\nc')
  assert.equal(await applied('a\nb', 'a\nX\nY', 'unstaged', '-b', '+X'), 'a\nX\n')
  assert.equal(await applied('a\nb', 'a\nb\nc', 'staged', '+c'), 'a\nb\n')
  assert.equal(await applied('x\ny', 'X\nY', 'unstaged', '-x', '+X'), 'X\ny')
  assert.equal(await applied('x\ny', 'X\nY', 'staged', '-x', '+X'), 'x\nY')
})

test('a refused new file is not left in the index', async () => {
  const dir = await repo({ 'a.txt': 'a\n' })
  writeFileSync(join(dir, 'new.txt'), 'one\n')
  const view = await fileDiff(dir, 'new.txt', 'unstaged')
  writeFileSync(join(dir, 'new.txt'), 'one\ntwo\n')
  await assert.rejects(applyLines(dir, 'new.txt', 'unstaged', ids(view, '+one'), view.version), (e) => e.code === 'stale_diff')
  assert.deepEqual((await status(dir)).unstaged, [{ path: 'new.txt', status: '?' }])
  rmSync(dir, { recursive: true })
})

test('a name with brackets is not a pattern', async () => {
  const dir = await repo({ 'keep.txt': 'x\n' })
  writeFileSync(join(dir, '[id].ts'), 'a\n')
  writeFileSync(join(dir, 'i.ts'), 'b\n')
  await stageFile(dir, '[id].ts')
  assert.deepEqual((await status(dir)).staged.map((f) => f.path), ['[id].ts'])
  rmSync(dir, { recursive: true })
})

test('unstages part of a new file, whatever its name', async () => {
  for (const name of ['new.txt', 'два слова.txt', 'tab\there.txt']) {
    const dir = await repo({ 'keep.txt': 'x\n' })
    writeFileSync(join(dir, name), 'one\ntwo\nthree\n')
    await stageFile(dir, name)
    const view = await fileDiff(dir, name, 'staged')
    await applyLines(dir, name, 'staged', ids(view, '+two'), view.version)
    assert.equal(await indexText(dir, name), 'one\nthree\n')
    const rest = await fileDiff(dir, name, 'staged')
    await applyLines(dir, name, 'staged', ids(rest, '+one', '+three'), rest.version)
    assert.deepEqual((await status(dir)).staged, [])
    rmSync(dir, { recursive: true })
  }
})

test('stages part of a deleted file', async () => {
  const dir = await repo({ 'a.txt': 'one\ntwo\nthree\n' })
  rmSync(join(dir, 'a.txt'))
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '-two'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), 'one\nthree\n')
  rmSync(dir, { recursive: true })
})

test('unstages a partly staged file before the first commit and keeps it on disk', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'line-stage-'))
  await git(dir, ['init', '-q', '-b', 'main'])
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+two'), view.version)
  await unstageFile(dir, 'a.txt')
  assert.deepEqual(await status(dir), { staged: [], unstaged: [{ path: 'a.txt', status: '?' }] })
  assert.equal(readFileSync(join(dir, 'a.txt'), 'utf8'), 'one\ntwo\n')
  rmSync(dir, { recursive: true })
})

test('unstages a partly staged file when there is a commit', async () => {
  const dir = await repo({ 'a.txt': 'one\n' })
  writeFileSync(join(dir, 'a.txt'), 'one\ntwo\nthree\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+two'), view.version)
  await unstageFile(dir, 'a.txt')
  assert.equal(await indexText(dir, 'a.txt'), 'one\n')
  rmSync(dir, { recursive: true })
})

test('counts added and removed lines, untracked files included', async () => {
  const dir = await repo({ 'a.txt': 'one\ntwo\n' })
  writeFileSync(join(dir, 'a.txt'), 'one\nTWO\nthree\n')
  writeFileSync(join(dir, 'new.txt'), 'x\ny')
  writeFileSync(join(dir, 'bin'), Buffer.from([1, 0, 2]))
  assert.deepEqual((await statusWithCounts(dir)).unstaged, [
    { path: 'a.txt', status: 'M', added: 2, removed: 1 },
    { path: 'bin', status: '?' },
    { path: 'new.txt', status: '?', added: 2, removed: 0 },
  ])
  await stageFile(dir, 'a.txt')
  assert.deepEqual((await statusWithCounts(dir)).staged, [{ path: 'a.txt', status: 'M', added: 2, removed: 1 }])
  rmSync(dir, { recursive: true })
})

test('stages and unstages a folder or everything, with and without a commit', async () => {
  const empty = mkdtempSync(join(tmpdir(), 'line-stage-'))
  await git(empty, ['init', '-q', '-b', 'main'])
  for (const dir of [empty, await repo({ 'keep.txt': 'x\n' })]) {
    const staged = async () => (await status(dir)).staged.map((f) => f.path)
    mkdirSync(join(dir, 'src/deep'), { recursive: true })
    mkdirSync(join(dir, 'src2'))
    for (const name of ['src/a.txt', 'src/deep/b.txt', 'src2/c.txt', 'd.txt']) writeFileSync(join(dir, name), 'x\n')
    await stageFolder(dir, 'src')
    assert.deepEqual(await staged(), ['src/a.txt', 'src/deep/b.txt'])
    await stageFolder(dir, '')
    await unstageFolder(dir, 'src')
    assert.deepEqual((await staged()).filter((p) => p !== 'keep.txt'), ['d.txt', 'src2/c.txt'])
    await unstageFolder(dir, '')
    assert.deepEqual(await staged(), [])
    rmSync(dir, { recursive: true })
  }
})

test('does not stage a folder with an unresolved conflict', async () => {
  const dir = await repo({ 'a.txt': 'base\n' })
  await git(dir, ['checkout', '-q', '-b', 'other'])
  writeFileSync(join(dir, 'a.txt'), 'other\n')
  await git(dir, ['commit', '-qam', 'other'])
  await git(dir, ['checkout', '-q', 'main'])
  writeFileSync(join(dir, 'a.txt'), 'main\n')
  await git(dir, ['commit', '-qam', 'main'])
  await git(dir, ['merge', 'other']).catch(() => {})
  await assert.rejects(stageFolder(dir, ''), (e) => e.code === 'conflict')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  assert.equal(view.conflict, true)
  await assert.rejects(applyLines(dir, 'a.txt', 'unstaged', [0], view.version), (e) => e.code === 'no_lines')
  rmSync(dir, { recursive: true })
})

test('keeps bytes that are not UTF-8', async () => {
  const dir = await repo({ 'a.txt': 'x\n' })
  const latin = (text) => Buffer.from(text, 'latin1')
  writeFileSync(join(dir, 'a.txt'), latin('caf\xe9\n'))
  await stageFile(dir, 'a.txt')
  writeFileSync(join(dir, 'a.txt'), latin('caf\xe9\none\ntwo\n'))
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+one'), view.version)
  assert.deepEqual(await gitBytes(dir, ['show', ':a.txt']), latin('caf\xe9\none\n'))
  rmSync(dir, { recursive: true })
})

test('stages part of a new CRLF file that git stores with LF', async () => {
  const dir = await repo({ '.gitattributes': '* text=auto\n' })
  writeFileSync(join(dir, 'new.txt'), 'one\r\ntwo\r\n')
  const view = await fileDiff(dir, 'new.txt', 'unstaged')
  await applyLines(dir, 'new.txt', 'unstaged', ids(view, '+two'), view.version)
  assert.equal(await indexText(dir, 'new.txt'), 'two\n')
  rmSync(dir, { recursive: true })
})

test('restores part of a file whose removal is staged, and keeps the executable bit', async () => {
  const dir = await repo({ 'run.sh': 'one\ntwo\n' })
  await git(dir, ['update-index', '--chmod=+x', 'run.sh'])
  await git(dir, ['commit', '-qm', 'executable'])
  await git(dir, ['rm', '-q', '--cached', 'run.sh'])
  const view = await fileDiff(dir, 'run.sh', 'staged')
  await applyLines(dir, 'run.sh', 'staged', ids(view, '-two'), view.version)
  assert.equal(await indexText(dir, 'run.sh'), 'two\n')
  assert.match(await git(dir, ['ls-files', '--stage']), /^100755 /)
  rmSync(dir, { recursive: true })
})

test('lists a file renamed on disk once, with its old name', async () => {
  const root = mkdtempSync(join(tmpdir(), 'line-stage-'))
  await git(root, ['init', '-q', '-b', 'main'])
  writeFileSync(join(root, 'old.txt'), 'one\ntwo\nthree\n')
  await git(root, ['add', '.'])
  rmSync(join(root, 'old.txt'))
  writeFileSync(join(root, 'new.txt'), 'one\ntwo\nthree\n')
  await git(root, ['add', '--intent-to-add', 'new.txt']) // as after staging a part of a new file
  const { unstaged } = await status(root)
  assert.deepEqual(unstaged, [{ path: 'new.txt', status: 'R', from: 'old.txt' }])
  rmSync(root, { recursive: true })
})

test('empty lines keep their sign whatever the git settings are', async () => {
  const root = mkdtempSync(join(tmpdir(), 'line-stage-'))
  await git(root, ['init', '-q', '-b', 'main'])
  await git(root, ['config', 'diff.suppressBlankEmpty', 'true'])
  writeFileSync(join(root, 'a.txt'), 'one\n\ntwo\n')
  await git(root, ['add', '.'])
  writeFileSync(join(root, 'a.txt'), 'one\n\nTWO\n')
  const { lines } = await fileDiff(root, 'a.txt', 'unstaged')
  assert.deepEqual(lines, [' one', ' ', '-two', '+TWO'])
  rmSync(root, { recursive: true })
})

test('reports the message of git when it cannot write the index', async () => {
  const root = mkdtempSync(join(tmpdir(), 'line-stage-'))
  await git(root, ['init', '-q', '-b', 'main'])
  writeFileSync(join(root, 'a.txt'), 'one\n')
  writeFileSync(join(root, '.git', 'index.lock'), '') // another git command is running
  await assert.rejects(stageFile(root, 'a.txt'), /index\.lock/)
  rmSync(root, { recursive: true })
})

test('tells an unchanged file, a binary file and a conflict apart', async () => {
  const dir = await repo({ 'a.txt': 'one\n' })
  const views = [await fileDiff(dir, 'a.txt', 'unstaged')]
  writeFileSync(join(dir, 'a.txt'), 'one\0two\n')
  views.push(await fileDiff(dir, 'a.txt', 'unstaged'))
  writeFileSync(join(dir, 'a.txt'), 'three\n')
  await putConflict(dir, 'a.txt', [1, 2, 3])
  views.push(await fileDiff(dir, 'a.txt', 'unstaged'))
  views.push(await fileDiff(dir, 'a.txt', 'staged'))

  assert.deepEqual(views.map(({ binary, conflict, lines }) => ({ binary, conflict, lines })), [
    { binary: false, conflict: false, lines: [' one'] },
    { binary: true, conflict: false, lines: [] },
    { binary: false, conflict: true, lines: [] },
    { binary: false, conflict: true, lines: [] },
  ])
  const versions = views.slice(0, 3).map((view) => view.version)
  assert.equal(new Set(versions).size, 3) // the open tab reloads only when the version is new
  rmSync(dir, { recursive: true })
})

test('stages a binary file and a conflict only as a whole', async () => {
  const dir = await repo({ 'a.txt': 'one\n' })
  writeFileSync(join(dir, 'a.txt'), 'one\0two\n')
  const binary = await fileDiff(dir, 'a.txt', 'unstaged')
  await assert.rejects(applyLines(dir, 'a.txt', 'unstaged', [], binary.version), { code: 'no_lines' })
  await putConflict(dir, 'a.txt', [1, 2, 3])
  const conflict = await fileDiff(dir, 'a.txt', 'unstaged')
  await assert.rejects(applyLines(dir, 'a.txt', 'unstaged', [], conflict.version), { code: 'no_lines' })
  rmSync(dir, { recursive: true })
})

test('shows the text of a file as it is', async () => {
  const dir = await repo({ 'a.txt': '' })
  writeFileSync(join(dir, 'a.txt'), 'größe\nold mac\rBinary files are fun\r\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  assert.equal(view.binary, false)
  assert.deepEqual(view.lines, ['+größe', '+old mac\rBinary files are fun'])
  rmSync(dir, { recursive: true })
})

test('a staged line goes after the old line that stays', async () => {
  const dir = await repo({ 'a.txt': 'a\nb\n' })
  writeFileSync(join(dir, 'a.txt'), 'A\nB\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+A'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), 'a\nA\nb\n')
  rmSync(dir, { recursive: true })
})

/** Writes a conflict into the index. `stages` are the versions that exist: 1 base, 2 ours, 3 theirs. */
async function putConflict(dir, path, stages) {
  const blob = (await git(dir, ['hash-object', '-w', '--stdin'], { input: 'text\n' })).trim()
  const entries = stages.map((stage) => `100644 ${blob} ${stage}\t${path}\n`)
  const removeOld = `0 ${'0'.repeat(blob.length)}\t${path}\n`
  await git(dir, ['update-index', '--index-info'], { input: removeOld + entries.join('') })
}

test('lists every kind of conflict once, as a conflict', async () => {
  const kinds = { both: [1, 2, 3], bothAdded: [2, 3], bothDeleted: [1], usDeleted: [1, 3], themDeleted: [1, 2], usAdded: [2], themAdded: [3] }
  const dir = await repo({ 'a.txt': 'a\n' })
  for (const [name, stages] of Object.entries(kinds)) await putConflict(dir, name, stages)
  const { staged, unstaged } = await status(dir)
  assert.deepEqual(staged, [])
  assert.deepEqual(unstaged, Object.keys(kinds).sort().map((path) => ({ path, status: 'U' })))
  rmSync(dir, { recursive: true })
})

test('a conflict elsewhere does not stop a folder', async () => {
  const dir = await repo({ 'a.txt': 'a\n' })
  mkdirSync(join(dir, 'app'))
  writeFileSync(join(dir, 'app', 'x.txt'), 'x\n')
  await putConflict(dir, 'apple/y.txt', [1, 2, 3])
  await stageFolder(dir, 'app')
  assert.equal(await indexText(dir, 'app/x.txt'), 'x\n')
  await assert.rejects(stageFolder(dir, 'apple'), { code: 'conflict', message: /apple\/y\.txt/ })
  rmSync(dir, { recursive: true })
})

test('lists staged and unstaged changes apart, renames and copies with the old name', async () => {
  const text = 'one\ntwo\nthree\nfour\n'
  const dir = await repo({ 'a.txt': text, 'b.txt': 'b\n', 'source.txt': text + 'five\n' })
  await git(dir, ['config', 'status.renames', 'copies'])
  await git(dir, ['mv', 'a.txt', 'moved.txt'])
  writeFileSync(join(dir, 'source.txt'), text + 'six\n')
  writeFileSync(join(dir, 'copy.txt'), text + 'five\n')
  await git(dir, ['add', '.'])
  writeFileSync(join(dir, 'b.txt'), 'B\n')
  const { staged, unstaged } = await status(dir)
  assert.deepEqual(staged, [
    { path: 'copy.txt', status: 'C', from: 'source.txt' },
    { path: 'moved.txt', status: 'R', from: 'a.txt' },
    { path: 'source.txt', status: 'M' },
  ])
  assert.deepEqual(unstaged, [{ path: 'b.txt', status: 'M' }])
  rmSync(dir, { recursive: true })
})

test('counts lines only where that makes sense', async () => {
  const dir = await repo({ 'binary.dat': 'a\0', 'tab\there.txt': 'a\n' })
  writeFileSync(join(dir, 'binary.dat'), 'b\0')
  writeFileSync(join(dir, 'tab\there.txt'), 'a\nb\n')
  writeFileSync(join(dir, 'new-end.txt'), 'a\nb\n')
  writeFileSync(join(dir, 'new-no-end.txt'), 'a\nb')
  writeFileSync(join(dir, 'new-limit.txt'), 'a'.repeat(1024 * 1024))
  writeFileSync(join(dir, 'new-too-big.txt'), 'a'.repeat(1024 * 1024 + 1))
  const { unstaged } = await statusWithCounts(dir)
  assert.deepEqual(unstaged, [
    { path: 'binary.dat', status: 'M' },
    { path: 'tab\there.txt', status: 'M', added: 1, removed: 0 },
    { path: 'new-end.txt', status: '?', added: 2, removed: 0 },
    { path: 'new-limit.txt', status: '?', added: 1, removed: 0 },
    { path: 'new-no-end.txt', status: '?', added: 2, removed: 0 },
    { path: 'new-too-big.txt', status: '?' },
  ])
  rmSync(dir, { recursive: true })
})

test('says why git did not start', async () => {
  await assert.rejects(git('/no/such/folder', ['status']), /ENOENT/)
})

test('shows the whole file when all its changes are staged', async () => {
  const dir = await repo({ 'a.txt': 'one\n' })
  const linesAfterStaging = async (text) => {
    writeFileSync(join(dir, 'a.txt'), text)
    await stageFile(dir, 'a.txt')
    return fileDiff(dir, 'a.txt', 'unstaged')
  }
  const first = await linesAfterStaging('größe\n\ntwo\n')
  const second = await linesAfterStaging('größe\r\ntwo')
  assert.deepEqual(first.lines, [' größe', ' ', ' two'])
  assert.deepEqual(second.lines, [' größe', ' two', '\\ No newline at end of file'])
  assert.notEqual(first.version, second.version)
  rmSync(dir, { recursive: true })
})

test('shows a new file from the disk after it was unstaged', async () => {
  const dir = await repo({ 'a.txt': 'a\n' })
  writeFileSync(join(dir, 'new.txt'), 'new\n')
  assert.deepEqual((await fileDiff(dir, 'new.txt', 'staged')).lines, [' new'])
  rmSync(dir, { recursive: true })
})

test('has no lines for a file without text', async () => {
  const dir = await repo({ 'binary.dat': 'a\0b', 'empty.txt': '', 'gone.txt': 'x\n' })
  rmSync(join(dir, 'gone.txt'))
  await stageFile(dir, 'gone.txt')
  for (const path of ['binary.dat', 'empty.txt', 'gone.txt']) {
    assert.deepEqual((await fileDiff(dir, path, 'unstaged')).lines, [], path)
  }
  rmSync(dir, { recursive: true })
})

test('shows the staged version of a file, not the one on the disk', async () => {
  const dir = await repo({ 'a.txt': 'one\ntwo\n' })
  writeFileSync(join(dir, 'a.txt'), 'changed on disk\n')
  assert.deepEqual((await fileDiff(dir, 'a.txt', 'staged')).lines, [' one', ' two'])
  rmSync(dir, { recursive: true })
})

// ---- Renamed files

const TEN = Array.from({ length: 10 }, (_, i) => `line ${i + 1}`)
const textOf = (lines) => lines.join('\n') + '\n'

/** A repository where old.txt became new.txt on the disk, with `changed` lines in it. */
async function renamedRepo(changed = TEN) {
  const dir = await repo({ 'old.txt': textOf(TEN), 'other.txt': 'x\n' })
  renameSync(join(dir, 'old.txt'), join(dir, 'new.txt'))
  writeFileSync(join(dir, 'new.txt'), textOf(changed))
  return dir
}
const CHANGED = ['line 1', 'LINE 2', ...TEN.slice(2), 'line 11']
const letters = (files) => files.map((file) => [file.status, file.from, file.path].filter(Boolean).join(' '))

test('a file renamed on the disk is one renamed file', async () => {
  const dir = await renamedRepo(CHANGED)
  writeFileSync(join(dir, 'fresh.txt'), 'nothing alike\n')
  rmSync(join(dir, 'other.txt'))
  const indexBefore = await git(dir, ['ls-files', '--stage'])
  const temp = mkdtempSync(join(tmpdir(), 'line-stage-'))
  const tempBefore = process.env.TMPDIR
  process.env.TMPDIR = temp

  const { staged, unstaged } = await statusWithCounts(dir)
  if (tempBefore === undefined) delete process.env.TMPDIR
  else process.env.TMPDIR = tempBefore
  assert.deepEqual(staged, [])
  assert.deepEqual(unstaged, [
    { path: 'other.txt', status: 'D', added: 0, removed: 1 },
    { path: 'fresh.txt', status: '?', added: 1, removed: 0 },
    { path: 'new.txt', status: 'R', from: 'old.txt', added: 2, removed: 1 },
  ])
  assert.equal(await git(dir, ['ls-files', '--stage']), indexBefore) // looking changes nothing
  assert.deepEqual(readdirSync(temp), []) // and leaves nothing behind
  rmSync(temp, { recursive: true })
  rmSync(dir, { recursive: true })
})

test('a very different file is not a renamed one', async () => {
  const dir = await renamedRepo(['something', 'else'])
  assert.deepEqual(letters((await status(dir)).unstaged), ['D old.txt', '? new.txt'])
  rmSync(dir, { recursive: true })
})

test('finds renamed files with strange names, in a linked worktree and beside a nested repository', async () => {
  const dir = await repo({ '[a] b.txt': textOf(TEN) })
  const tree = join(dir, 'tree')
  await git(dir, ['worktree', 'add', '-q', tree])
  await git(tree, ['init', '-q', 'nested'])
  renameSync(join(tree, '[a] b.txt'), join(tree, 'имя\tс.txt'))
  assert.deepEqual((await status(tree)).unstaged, [
    { path: 'nested/', status: '?' },
    { path: 'имя\tс.txt', status: 'R', from: '[a] b.txt', added: 0, removed: 0 },
  ])
  rmSync(dir, { recursive: true })
})

test('a renamed binary file has no line counts', async () => {
  const dir = await repo({ 'old.bin': 'a\0'.repeat(500) })
  renameSync(join(dir, 'old.bin'), join(dir, 'new.bin'))
  const expected = { path: 'new.bin', status: 'R', from: 'old.bin' }
  assert.deepEqual((await statusWithCounts(dir)).unstaged, [expected])
  await stageFile(dir, 'new.bin', 'old.bin')
  assert.deepEqual((await statusWithCounts(dir)).staged, [expected])
  rmSync(dir, { recursive: true })
})

test('the diff of a renamed file has only the real changes, on both sides', async () => {
  const dir = await renamedRepo(CHANGED)
  const expected = [' line 1', '-line 2', '+LINE 2', ...TEN.slice(2).map((line) => ' ' + line), '+line 11']
  const unstaged = await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')
  assert.deepEqual([unstaged.renamedFrom, unstaged.lines], ['old.txt', expected])

  await stageFile(dir, 'new.txt', 'old.txt')
  assert.deepEqual((await statusWithCounts(dir)).staged, [{ path: 'new.txt', status: 'R', from: 'old.txt', added: 2, removed: 1 }])
  const staged = await fileDiff(dir, 'new.txt', 'staged', 'old.txt')
  assert.deepEqual([staged.renamedFrom, staged.lines], ['old.txt', expected])

  // The tab that showed the unstaged side is still open. There is nothing left to stage in it.
  const after = await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')
  assert.deepEqual([after.renamedFrom, after.lines], [undefined, CHANGED.map((line) => ' ' + line)])
  rmSync(dir, { recursive: true })
})

test('a file that was only renamed is shown as it is', async () => {
  const dir = await renamedRepo()
  const view = await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')
  assert.deepEqual([view.renamedFrom, view.lines], ['old.txt', TEN.map((line) => ' ' + line)])
  await stageFile(dir, 'new.txt', 'old.txt')
  const after = await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')
  assert.notEqual(after.version, view.version) // the text is the same, but the tab has to notice
  rmSync(dir, { recursive: true })
})

test('forgets the old name when it does not fit any more', async () => {
  const dir = await renamedRepo(CHANGED)
  const renamedFrom = async (side) => (await fileDiff(dir, 'new.txt', side, 'old.txt')).renamedFrom
  assert.equal(await renamedFrom('unstaged'), 'old.txt')
  assert.equal(await renamedFrom('staged'), undefined)

  writeFileSync(join(dir, 'old.txt'), 'back again\n')
  assert.equal(await renamedFrom('unstaged'), undefined)
  rmSync(join(dir, 'old.txt'))
  assert.equal((await fileDiff(dir, 'new.txt', 'unstaged', 'no-such.txt')).renamedFrom, undefined)
  assert.equal((await fileDiff(dir, 'gone.txt', 'unstaged', 'old.txt')).renamedFrom, undefined)

  await git(dir, ['add', '--intent-to-add', 'new.txt'])
  assert.equal(await renamedFrom('unstaged'), 'old.txt')

  await git(dir, ['add', 'new.txt']) // the new file is staged, the removal of the old one is not
  assert.equal(await renamedFrom('staged'), undefined)
  assert.equal(await renamedFrom('unstaged'), undefined)
  await git(dir, ['add', 'old.txt'])
  assert.equal(await renamedFrom('staged'), 'old.txt')
  assert.equal((await fileDiff(dir, 'new.txt', 'staged', 'no-such.txt')).renamedFrom, undefined)
  rmSync(dir, { recursive: true })
})

test('staging some lines of a renamed file stages the new name with them', async () => {
  const dir = await renamedRepo(CHANGED)
  chmodSync(join(dir, 'new.txt'), 0o755)
  const blob = (await git(dir, ['rev-parse', 'HEAD:old.txt'])).trim()
  await git(dir, ['update-index', '--cacheinfo', `100755,${blob},old.txt`])
  const view = await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')
  await applyLines(dir, 'new.txt', 'unstaged', ids(view, '+line 11'), view.version, 'old.txt')

  const { staged, unstaged } = await status(dir)
  assert.deepEqual([letters(staged), letters(unstaged)], [['R old.txt new.txt'], ['M new.txt']])
  assert.equal(await indexText(dir, 'new.txt'), textOf([...TEN, 'line 11']))
  assert.match(await git(dir, ['ls-files', '--stage', 'new.txt']), /^100755 /)
  assert.deepEqual((await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')).lines.slice(0, 3), [' line 1', '-line 2', '+LINE 2'])
  rmSync(dir, { recursive: true })
})

test('staging all lines of a renamed file stages the whole file', async () => {
  const dir = await renamedRepo(CHANGED)
  const view = await fileDiff(dir, 'new.txt', 'unstaged', 'old.txt')
  await applyLines(dir, 'new.txt', 'unstaged', ids(view, '-line 2', '+LINE 2', '+line 11'), view.version, 'old.txt')
  const { staged, unstaged } = await status(dir)
  assert.deepEqual([letters(staged), unstaged], [['R old.txt new.txt'], []])
  rmSync(dir, { recursive: true })
})

test('unstaging lines of a renamed file keeps the new name', async () => {
  const dir = await renamedRepo(CHANGED)
  await stageFile(dir, 'new.txt', 'old.txt')
  let view = await fileDiff(dir, 'new.txt', 'staged', 'old.txt')
  await applyLines(dir, 'new.txt', 'staged', ids(view, '+line 11'), view.version, 'old.txt')
  assert.equal(await indexText(dir, 'new.txt'), textOf(CHANGED.slice(0, -1)))

  view = await fileDiff(dir, 'new.txt', 'staged', 'old.txt')
  await applyLines(dir, 'new.txt', 'staged', ids(view, '-line 2', '+LINE 2'), view.version, 'old.txt')
  assert.equal(await indexText(dir, 'new.txt'), textOf(TEN))
  assert.deepEqual(letters((await status(dir)).staged), ['R old.txt new.txt'])
  rmSync(dir, { recursive: true })
})

test('unstaging a renamed file brings the old name back', async () => {
  const dir = await renamedRepo(CHANGED)
  await stageFile(dir, 'new.txt', 'old.txt')
  await unstageFile(dir, 'new.txt', 'old.txt')
  const { staged, unstaged } = await status(dir)
  assert.deepEqual([staged, letters(unstaged)], [[], ['R old.txt new.txt']])
  assert.equal(readFileSync(join(dir, 'new.txt'), 'utf8'), textOf(CHANGED))
  rmSync(dir, { recursive: true })
})

test('a file moved to another folder is staged and unstaged with that folder', async () => {
  const dir = await repo({ 'old.txt': textOf(TEN), 'stay.txt': 'x\n' })
  mkdirSync(join(dir, 'to'))
  renameSync(join(dir, 'old.txt'), join(dir, 'to/old.txt'))
  writeFileSync(join(dir, 'stay.txt'), 'y\n')

  await stageFolder(dir, 'to')
  let files = await status(dir)
  assert.deepEqual([letters(files.staged), letters(files.unstaged)], [['R old.txt to/old.txt'], ['M stay.txt']])

  await unstageFolder(dir, 'to')
  files = await status(dir)
  assert.deepEqual([files.staged, letters(files.unstaged)], [[], ['M stay.txt', 'R old.txt to/old.txt']])
  rmSync(dir, { recursive: true })
})

test('a folder without changes stages and unstages nothing', async () => {
  const dir = await repo({ 'a.txt': 'a\n', 'b.txt': 'b\n' })
  writeFileSync(join(dir, 'a.txt'), 'A\n')
  await stageFolder(dir, 'empty')
  assert.deepEqual((await status(dir)).staged, [])
  await stageFile(dir, 'a.txt')
  await unstageFolder(dir, 'empty')
  assert.deepEqual(letters((await status(dir)).staged), ['M a.txt'])
  rmSync(dir, { recursive: true })
})

// ---- Images

const PNG = Buffer.from('\x89PNG\r\n\x1a\n\0first', 'latin1')
const OTHER_PNG = Buffer.from('\x89PNG\r\n\x1a\n\0second', 'latin1')
const pngAddress = (bytes) => `data:image/png;base64,${bytes.toString('base64')}`

test('an image comes in both versions, on both sides', async () => {
  const dir = await repo({ 'a.png': PNG })
  const view = (path, side, from) => fileDiff(dir, path, side, from)
  assert.deepEqual((await view('a.png', 'unstaged')).images, { before: null, after: pngAddress(PNG) })

  writeFileSync(join(dir, 'a.png'), OTHER_PNG)
  const changed = await view('a.png', 'unstaged')
  assert.deepEqual([changed.binary, changed.images], [true, { before: pngAddress(PNG), after: pngAddress(OTHER_PNG) }])
  writeFileSync(join(dir, 'a.png'), Buffer.concat([OTHER_PNG, PNG]))
  assert.notEqual((await view('a.png', 'unstaged')).version, changed.version) // the diff itself is the same

  writeFileSync(join(dir, 'a.png'), OTHER_PNG)
  await stageFile(dir, 'a.png')
  writeFileSync(join(dir, 'a.png'), PNG)
  assert.deepEqual((await view('a.png', 'staged')).images, changed.images)
  assert.deepEqual((await view('a.png', 'unstaged')).images, { before: pngAddress(OTHER_PNG), after: pngAddress(PNG) })
  rmSync(dir, { recursive: true })
})

test('a new, a deleted and a renamed image', async () => {
  const dir = await repo({ 'gone.png': PNG, 'old.png': Buffer.concat([PNG, Buffer.alloc(500)]) })
  writeFileSync(join(dir, 'new.JPG'), PNG)
  rmSync(join(dir, 'gone.png'))
  const images = async (path, side = 'unstaged', from) => (await fileDiff(dir, path, side, from)).images
  const jpeg = { before: null, after: pngAddress(PNG).replace('png', 'jpeg') }
  assert.deepEqual(await images('new.JPG'), jpeg)
  writeFileSync(join(dir, 'new.jpeg'), PNG)
  assert.deepEqual(await images('new.jpeg'), jpeg)
  await git(dir, ['add', '--intent-to-add', 'new.JPG'])
  assert.deepEqual(await images('new.JPG'), jpeg)
  assert.deepEqual(await images('gone.png'), { before: pngAddress(PNG), after: null })
  await stageFile(dir, 'gone.png')
  assert.deepEqual(await images('gone.png', 'staged'), { before: pngAddress(PNG), after: null })

  const old = readFileSync(join(dir, 'old.png'))
  const renamed = Buffer.concat([old, PNG])
  rmSync(join(dir, 'old.png'))
  writeFileSync(join(dir, 'moved.png'), renamed)
  const expected = { before: pngAddress(old), after: pngAddress(renamed) }
  assert.deepEqual(await images('moved.png', 'unstaged', 'old.png'), expected)
  await stageFile(dir, 'moved.png', 'old.png')
  assert.deepEqual(await images('moved.png', 'staged', 'old.png'), expected)
  rmSync(dir, { recursive: true })
})

test('only images that are not too large are shown', async () => {
  const limit = 5 * 1024 * 1024
  const dir = await repo({ 'a.bin': PNG, 'a.png': PNG, 'empty.png': '', 'text.txt': 'a\n' })
  const images = async (path, side = 'unstaged') => (await fileDiff(dir, path, side)).images
  writeFileSync(join(dir, 'a.bin'), OTHER_PNG)
  for (const path of ['a.bin', 'empty.png', 'text.txt']) assert.equal(await images(path), null, path)

  writeFileSync(join(dir, 'a.png'), Buffer.alloc(limit))
  assert.equal((await images('a.png')).before, pngAddress(PNG))
  await stageFile(dir, 'a.png')
  assert.notEqual(await images('a.png'), null) // without changes
  writeFileSync(join(dir, 'a.png'), PNG)
  assert.equal((await images('a.png')).after, pngAddress(PNG))
  writeFileSync(join(dir, 'a.png'), Buffer.alloc(limit + 1))
  assert.equal(await images('a.png'), null)
  await stageFile(dir, 'a.png')
  assert.equal(await images('a.png', 'staged'), null) // too large in the index
  assert.equal(await images('a.png'), null) // and without changes
  writeFileSync(join(dir, 'a.png'), PNG)
  assert.equal(await images('a.png'), null) // the old version is too large
  rmSync(dir, { recursive: true })
})

test('an image with a conflict is not shown as a new one', async () => {
  const dir = await repo({ 'a.png': PNG })
  const commit = async (bytes) => {
    writeFileSync(join(dir, 'a.png'), bytes)
    await git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qam', 'change'])
  }
  await git(dir, ['checkout', '-qb', 'other'])
  await commit(OTHER_PNG)
  await git(dir, ['checkout', '-q', '-'])
  await commit(Buffer.concat([PNG, PNG]))
  await assert.rejects(git(dir, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'merge', '-q', 'other']))

  const { conflict, images } = await fileDiff(dir, 'a.png', 'unstaged')
  assert.deepEqual([conflict, images], [true, null])
  rmSync(dir, { recursive: true })
})

// ---- Small things

test('every replaced block keeps its own order', async () => {
  const dir = await repo({ 'a.txt': 'a\n1\n2\nb\n3\n4\nc\n' })
  writeFileSync(join(dir, 'a.txt'), 'a\nONE\nTWO\nb\nTHREE\nFOUR\nc\n')
  const view = await fileDiff(dir, 'a.txt', 'unstaged')
  await applyLines(dir, 'a.txt', 'unstaged', ids(view, '+ONE', '+THREE'), view.version)
  assert.equal(await indexText(dir, 'a.txt'), 'a\n1\nONE\n2\nb\n3\nTHREE\n4\nc\n')
  rmSync(dir, { recursive: true })
})

test('a name cannot make a text file look binary', async () => {
  const dir = await repo({ 'a.txt': 'a\n' })
  mkdirSync(join(dir, 'my Binary files '))
  writeFileSync(join(dir, 'my Binary files ', 'a.txt'), 'a\n')
  const { binary, lines } = await fileDiff(dir, 'my Binary files /a.txt', 'unstaged')
  assert.deepEqual([binary, lines], [false, ['+a']])
  rmSync(dir, { recursive: true })
})

test('refusals say what is wrong', async () => {
  const dir = await repo({ 'a.txt': 'a\n', 'a.bin': 'a\0' })
  writeFileSync(join(dir, 'a.txt'), 'b\n')
  await assert.rejects(applyLines(dir, 'a.txt', 'unstaged', [0], 'old'), { message: 'The file changed since the diff was shown. Try again.' })
  writeFileSync(join(dir, 'a.bin'), 'b\0')
  const { version } = await fileDiff(dir, 'a.bin', 'unstaged')
  await assert.rejects(applyLines(dir, 'a.bin', 'unstaged', [], version), { message: 'This file can only be staged as a whole.' })
  await assert.rejects(git(dir, ['cat-file', '-s', 'nothing']), ({ message }) => message.length > 0 && message === message.trim())
  rmSync(dir, { recursive: true })
})
