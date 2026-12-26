// The diff of one file, and staging only some of its lines.
//
// Git is asked for the whole file as context, so the diff holds both versions of the file completely.
// To stage a few lines there is no need to build a patch: we put together the text the index should
// have and write it there.
import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { localCommits } from './commits.mjs'
import { fail } from './errors.mjs'
import { git, gitBytes, stageFile, unstageFile } from './git.mjs'

const DIFF = [
  '-c', 'diff.suppressBlankEmpty=false', // otherwise empty lines could come without their sign
  'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=100000000',
]

const IMAGE_TYPES = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg' }
const MAX_IMAGE_SIZE = 5 * 1024 * 1024 // both versions together have to fit into one answer, see worker.mjs

/**
 * What the diff tab shows. `lines` are the lines of the diff with their sign: ' ' for a line in both
 * versions, '-' removed, '+' added. The position in `lines` is the id of a line. Without changes the
 * lines are the whole file, all of them with ' '.
 *
 * A PNG or JPEG file has `images`: { before, after } as data: addresses, null where there is no such
 * version. Without changes there is only `after`.
 *
 * `side` is 'unstaged', 'staged' or 'committed': commits that are not pushed yet, only to look at.
 *
 * `from` is the old name of a renamed file. The answer has it only while the file is still a renamed one.
 */
export async function fileDiff(root, path, side, from) {
  const commits = side === 'committed' ? await localCommits(root) : null
  const isGone = side === 'committed' && !commits // the commits were pushed meanwhile
  const { diff, renamedFrom } = isGone ? { diff: '' } : await readDiff(root, path, side, from, commits)
  const binary = isBinary(diff)
  const conflict = isConflict(diff)

  const changedLines = diffLines(diff)
  if (changedLines.length > 0 || binary || conflict) {
    const images = binary && !conflict ? await changedImages(root, path, side, renamedFrom, commits) : null
    const version = versionOf(diff, renamedFrom)
    return {
      version: images ? hash([version, images]) : version, // a diff does not tell one image from another
      renamedFrom,
      binary,
      conflict,
      images,
      lines: changedLines.map(toReadable),
    }
  }

  const bytes = side === 'committed' ? await readFromGit(root, `HEAD:${path}`).catch(() => null) : await unchangedFile(root, path)
  const after = bytes && imageAddress(path, bytes)
  const images = after ? { before: null, after } : null
  const lines = linesOf(bytes)
  return { version: hash([renamedFrom, images, lines]), renamedFrom, binary, conflict, images, lines: lines.map(toReadable) }
}

/**
 * Stages the given lines, or unstages them when `side` is 'staged'. `version` tells which diff the
 * person was looking at: if the file has changed since, nothing is done.
 */
export async function applyLines(root, path, side, lineIds, version, from) {
  if (side === 'committed') fail('committed', 'These lines are committed already.')

  let { diff, untracked, renamedFrom } = await readDiff(root, path, side, from)
  if (versionOf(diff, renamedFrom) !== version) fail('stale_diff', 'The file changed since the diff was shown. Try again.')
  if (isBinary(diff) || isConflict(diff)) fail('no_lines', 'This file can only be staged as a whole.')

  if (allChangesPicked(diff, lineIds)) {
    if (side === 'unstaged') return stageFile(root, path, renamedFrom)
    // Unstaging a renamed file would bring its old name back too, but only lines were picked.
    if (!renamedFrom) return unstageFile(root, path)
  }

  if (untracked) {
    // Adds an empty entry to the index, so git knows the file and its line endings from now on.
    await git(root, ['add', '--intent-to-add', '--', path])
    diff = (await readDiff(root, path, side)).diff
  }
  await writeToIndex(root, path, textForIndex(diff, lineIds, side), renamedFrom)
}

// ---- Reading a diff

// Diffs are kept as latin1 strings: every byte is one character, so a file in any encoding survives.
async function readDiff(root, path, side, from, commits) {
  if (from && (await isRenamed(root, path, side, from, commits))) {
    const { oldName, newName } = versionNames(path, side, from, commits)
    const bytes = await gitBytes(root, [...DIFF, oldName, ...(newName ? [newName] : ['--', path])])
    return { diff: bytes.toString('latin1'), untracked: false, renamedFrom: from }
  }

  if (commits) {
    const bytes = await gitBytes(root, [...DIFF, commits.from, commits.to, '--', path])
    return { diff: bytes.toString('latin1'), untracked: false }
  }

  if (side === 'staged') {
    const bytes = await gitBytes(root, [...DIFF, '--cached', '--', path])
    return { diff: bytes.toString('latin1'), untracked: false }
  }

  if ((await isInIndex(root, path)) || !existsSync(join(root, path))) {
    const bytes = await gitBytes(root, [...DIFF, '--', path])
    return { diff: bytes.toString('latin1'), untracked: false }
  }

  // Git shows no diff for an untracked file, so it is compared with an empty one.
  // With --no-index the exit code 1 means "the files differ".
  const bytes = await gitBytes(root, [...DIFF, '--no-index', '--', '/dev/null', path], { okCodes: [1] })
  return { diff: bytes.toString('latin1'), untracked: true }
}

/** Names git has for the old and the new version of a file. The new one is null when it is on the disk. */
function versionNames(path, side, oldPath, commits) {
  if (commits) return { oldName: `${commits.from}:${oldPath}`, newName: `${commits.to}:${path}` }
  if (side === 'staged') return { oldName: `HEAD:${oldPath}`, newName: `:0:${path}` }
  return { oldName: `:0:${oldPath}`, newName: null }
}

/** The tab may stay open for long, so what was a renamed file when it was opened may not be one now. */
async function isRenamed(root, path, side, from, commits) {
  if (commits) {
    const has = async (commit, file) => (await sizeOf(root, `${commit}:${file}`)) !== null
    const { from: before, to: after } = commits
    return (await has(before, from)) && !(await has(before, path)) && !(await has(after, from)) && (await has(after, path))
  }

  const isOldInIndex = await isInIndex(root, from)
  if (side === 'staged') {
    return !isOldInIndex && (await isInIndex(root, path)) && (await sizeOf(root, `HEAD:${from}`)) !== null
  }

  const isMovedOnDisk = existsSync(join(root, path)) && !existsSync(join(root, from))
  // After `git add --intent-to-add` the index has the new file, but empty.
  const isNew = !(await sizeOf(root, `:0:${path}`))
  return isOldInIndex && isMovedOnDisk && isNew
}

async function isInIndex(root, path) {
  return (await git(root, ['ls-files', '--', path])) !== ''
}

/** Size of a file in a commit or the index, null when it is not there. */
async function sizeOf(root, name) {
  try {
    return Number(await git(root, ['cat-file', '-s', name]))
  } catch {
    return null
  }
}

/** Null when the file is deleted. */
function unchangedFile(root, path) {
  return readFromGit(root, `:0:${path}`).catch(() => readFile(join(root, path))).catch(() => null)
}

/** A file as lines of a diff without changes. Empty when there is no text to show. */
function linesOf(bytes) {
  if (!bytes || bytes.includes(0)) return [] // deleted or binary

  const lines = bytes.toString('latin1').split('\n').map((line) => ' ' + line)
  const endsWithNewline = lines.at(-1) === ' '
  if (endsWithNewline) lines.pop()
  else lines.push('\\ No newline at end of file')
  return lines
}

/** `name` is a file in a commit or the index, such as "HEAD:a.txt" or ":0:a.txt". */
function readFromGit(root, name) {
  return gitBytes(root, ['cat-file', 'blob', name])
}

// ---- Images

/** Both versions of an image, or null when the file is not an image or is too large. */
async function changedImages(root, path, side, renamedFrom, commits) {
  if (!isImage(path)) return null

  const { oldName, newName } = versionNames(path, side, renamedFrom ?? path, commits)
  const file = join(root, path)

  const oldSize = await sizeOf(root, oldName)
  const newSize = newName ? await sizeOf(root, newName) : await stat(file).then(({ size }) => size, () => null)
  if (oldSize > MAX_IMAGE_SIZE || newSize > MAX_IMAGE_SIZE) return null

  // An empty file is not an image. The index has one after `git add --intent-to-add`.
  const before = oldSize ? imageAddress(path, await readFromGit(root, oldName)) : null
  const after = newSize ? imageAddress(path, await (newName ? readFromGit(root, newName) : readFile(file))) : null
  return before || after ? { before, after } : null
}

function isImage(path) {
  return extname(path).toLowerCase() in IMAGE_TYPES
}

function imageAddress(path, bytes) {
  if (!isImage(path) || bytes.length === 0 || bytes.length > MAX_IMAGE_SIZE) return null
  return `data:${IMAGE_TYPES[extname(path).toLowerCase()]};base64,${bytes.toString('base64')}`
}

// ---- The text of a diff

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
function versionOf(diff, renamedFrom) {
  return hash([renamedFrom, isBinary(diff), isConflict(diff), diffLines(diff)])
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

/** `renamedFrom` is the old name of the file, it leaves the index. */
async function writeToIndex(root, path, text, renamedFrom) {
  const mode = await fileMode(root, path, renamedFrom)
  const input = Buffer.from(text, 'latin1')
  const blob = (await git(root, ['hash-object', '-w', '--stdin'], { input })).trim()

  const entries = [`${mode} ${blob}\t${path}\0`]
  if (renamedFrom) entries.unshift(`0 ${'0'.repeat(blob.length)}\t${renamedFrom}\0`) // mode 0 removes it
  await git(root, ['update-index', '-z', '--index-info'], { input: entries.join('') })
}

/** File mode such as 100644: from the index or, for a file whose removal is staged, from the last commit. */
async function fileMode(root, path, renamedFrom) {
  const entry =
    (await git(root, ['ls-files', '--stage', '--', path])) ||
    (renamedFrom && (await git(root, ['ls-files', '--stage', '--', renamedFrom]))) ||
    (await git(root, ['ls-tree', 'HEAD', '--', path]))
  return entry.split(' ')[0]
}
