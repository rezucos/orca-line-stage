// The diff of one file, and staging only some of its lines.
//
// Git is asked for the whole file as context, so the diff holds both versions of the file completely.
// To stage a few lines there is no need to build a patch: we put together the text the index should
// have and write it there.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fail } from './errors.mjs'
import { git, gitBytes, stageFile, unstage } from './git.mjs'

const DIFF = [
  '-c', 'diff.suppressBlankEmpty=false', // otherwise empty lines could come without their sign
  'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=100000000',
]

/**
 * What the diff tab shows. `lines` are the lines of the diff with their sign: ' ' for a line in both
 * versions, '-' removed, '+' added. The position in `lines` is the id of a line. Without changes the
 * lines are the whole file, all of them with ' '.
 */
export async function fileDiff(root, path, side) {
  const { diff } = await readDiff(root, path, side)
  const binary = isBinary(diff)
  const conflict = isConflict(diff)

  const changedLines = diffLines(diff)
  if (changedLines.length > 0 || binary || conflict) {
    return { version: versionOf(diff), binary, conflict, lines: changedLines.map(toReadable) }
  }

  const lines = await unchangedLines(root, path)
  return { version: hash(lines), binary, conflict, lines: lines.map(toReadable) }
}

/**
 * Stages the given lines, or unstages them when `side` is 'staged'. `version` tells which diff the
 * person was looking at: if the file has changed since, nothing is done.
 */
export async function applyLines(root, path, side, lineIds, version) {
  let { diff, untracked } = await readDiff(root, path, side)
  if (versionOf(diff) !== version) fail('stale_diff', 'The file changed since the diff was shown. Try again.')
  if (isBinary(diff) || isConflict(diff)) fail('no_lines', 'This file can only be staged as a whole.')

  if (allChangesPicked(diff, lineIds)) {
    await (side === 'staged' ? unstage(root, path) : stageFile(root, path))
    return
  }

  if (untracked) {
    // Adds an empty entry to the index, so git knows the file and its line endings from now on.
    await git(root, ['add', '--intent-to-add', '--', path])
    diff = (await readDiff(root, path, side)).diff
  }
  await writeToIndex(root, path, textForIndex(diff, lineIds, side))
}

// ---- Reading a diff

// Diffs are kept as latin1 strings: every byte is one character, so a file in any encoding survives.
async function readDiff(root, path, side) {
  if (side === 'staged') {
    const bytes = await gitBytes(root, [...DIFF, '--cached', '--', path])
    return { diff: bytes.toString('latin1'), untracked: false }
  }

  const isKnown = (await git(root, ['ls-files', '--', path])) !== ''
  if (isKnown || !existsSync(join(root, path))) {
    const bytes = await gitBytes(root, [...DIFF, '--', path])
    return { diff: bytes.toString('latin1'), untracked: false }
  }

  // Git shows no diff for an untracked file, so it is compared with an empty one.
  // With --no-index the exit code 1 means "the files differ".
  const bytes = await gitBytes(root, [...DIFF, '--no-index', '--', '/dev/null', path], { okCodes: [0, 1] })
  return { diff: bytes.toString('latin1'), untracked: true }
}

/** The file as lines of a diff without changes. Empty when there is no text to show. */
async function unchangedLines(root, path) {
  const bytes = await readFromIndex(root, path).catch(() => readFile(join(root, path))).catch(() => null)
  if (!bytes || bytes.length === 0 || bytes.includes(0)) return [] // deleted, empty or binary

  const lines = bytes.toString('latin1').split('\n').map((line) => ' ' + line)
  const endsWithNewline = lines.at(-1) === ' '
  if (endsWithNewline) lines.pop()
  else lines.push('\\ No newline at end of file')
  return lines
}

function readFromIndex(root, path) {
  return gitBytes(root, ['cat-file', 'blob', `:0:${path}`])
}

const isBinary = (diff) => /^Binary files /m.test(diffHeader(diff))
const isConflict = (diff) => diff.startsWith('diff --cc ') || diff.startsWith('* Unmerged path ')

/** Position right after the "@@ ... @@" line, where the text of the file starts; -1 without changes. */
function textStart(diff) {
  const marker = diff.indexOf('\n@@ ')
  return marker === -1 ? -1 : diff.indexOf('\n', marker + 1) + 1
}

function diffHeader(diff) {
  const start = textStart(diff)
  return start === -1 ? diff : diff.slice(0, start)
}

function diffLines(diff) {
  const start = textStart(diff)
  if (start === -1) return []
  return diff.slice(start).replace(/\n$/, '').split('\n')
}

/** Changes with everything the tab shows. A binary file and a conflict have no lines, so they count too. */
function versionOf(diff) {
  return hash([isBinary(diff), isConflict(diff), diffLines(diff)])
}

function hash(value) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex')
}

function toReadable(line) {
  return Buffer.from(line, 'latin1').toString('utf8').replace(/\r$/, '')
}

// ---- Writing the index

function allChangesPicked(diff, lineIds) {
  const picked = new Set(lineIds)
  return diffLines(diff).every((line, id) => !isChange(line) || picked.has(id))
}

const isChange = (line) => line[0] === '-' || line[0] === '+'

/** Text the index should have after the picked lines are staged or unstaged. */
function textForIndex(diff, lineIds, side) {
  const picked = new Set(lineIds)
  // The index still has the removed lines when we stage, and already has the added ones when we unstage.
  const signInIndex = side === 'staged' ? '+' : '-'

  const result = []
  let removed = []
  let added = []

  // A replaced block is all its removed lines and then all the added ones. The first added line stands
  // for the first removed one and so on, and in this order they go into the result.
  const finishBlock = () => {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      if (removed[i]?.keep) result.push(removed[i].text)
      if (added[i]?.keep) result.push(added[i].text)
    }
    removed = []
    added = []
  }

  const lines = diffLines(diff)
  lines.forEach((line, id) => {
    if (line[0] === '\\') return // "\ No newline at end of file", it is about the line before
    const endsWithNewline = lines[id + 1]?.[0] !== '\\'
    const text = line.slice(1) + (endsWithNewline ? '\n' : '')

    if (!isChange(line)) {
      finishBlock()
      result.push(text)
      return
    }
    // Picking a line moves it: into the index if it is not there, out of it if it is.
    const isInIndex = line[0] === signInIndex
    const keep = isInIndex !== picked.has(id)
    const block = line[0] === '-' ? removed : added
    block.push({ text, keep })
  })
  finishBlock()

  return joinLines(result)
}

/** Joins lines. One without a newline was the last in its file, but may not be the last any more. */
function joinLines(lines) {
  return lines.map((line, i) => (line.endsWith('\n') || i === lines.length - 1 ? line : line + '\n')).join('')
}

async function writeToIndex(root, path, text) {
  const mode = await fileMode(root, path)
  const input = Buffer.from(text, 'latin1')
  const blob = (await git(root, ['hash-object', '-w', '--stdin'], { input })).trim()
  await git(root, ['update-index', '--add', '--cacheinfo', `${mode},${blob},${path}`])
}

/** File mode such as 100644, from the index or, for a file whose removal is staged, from the last commit. */
async function fileMode(root, path) {
  const entry = (await git(root, ['ls-files', '--stage', '--', path])) || (await git(root, ['ls-tree', 'HEAD', '--', path]))
  return entry.split(' ')[0]
}
