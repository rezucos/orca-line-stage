// Runs git: the list of changed files, and staging whole files and folders.
// Staging single lines is in diff.mjs.
import { execFile } from 'node:child_process'
import { readFile, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { fail } from './errors.mjs'

const MAX_OUTPUT = 64 * 1024 * 1024
const MAX_COUNTED_FILE = 1024 * 1024

const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0', // reading must not get in the way of git commands the person runs
  GIT_LITERAL_PATHSPECS: '1', // a file named `[id].ts` is a name, not a pattern
}

/** Runs git and returns its raw output. `okCodes` are the exit codes that are not errors. */
export function gitBytes(cwd, args, { input, okCodes = [0] } = {}) {
  return new Promise((resolve, reject) => {
    const options = { cwd, env: GIT_ENV, maxBuffer: MAX_OUTPUT, encoding: 'buffer' }

    const child = execFile('git', args, options, (error, stdout, stderr) => {
      if (!error || okCodes.includes(error.code)) {
        resolve(stdout)
      } else {
        reject(new Error(stderr.toString().trim() || error.message))
      }
    })

    if (input !== undefined) child.stdin.end(input)
  })
}

export async function git(cwd, args, options) {
  const output = await gitBytes(cwd, args, options)
  return output.toString()
}

/** Top folder of the repository, or null when the path is not in one. */
export async function repoRoot(path) {
  try {
    const output = await git(path, ['rev-parse', '--show-toplevel'])
    return output.trim()
  } catch {
    return null
  }
}

// ---- List of changed files

/**
 * Changed files as { staged, unstaged }. Each file has a `path` and a `status` letter from git:
 * M, A, D, R..., '?' for an untracked file and 'U' for a conflict.
 */
export async function status(root) {
  const output = await git(root, ['status', '--porcelain=v1', '-z', '--untracked-files=all'])
  const entries = output.split('\0')
  const staged = []
  const unstaged = []

  while (entries.length > 0) {
    const entry = entries.shift()
    if (entry === '') continue

    // An entry is "XY path": X is the state in the index, Y the state on disk.
    const inIndex = entry[0]
    const onDisk = entry[1]
    const path = entry.slice(3)

    if (inIndex === '?') {
      unstaged.push({ path, status: '?' })
    } else if (isConflict(inIndex, onDisk)) {
      unstaged.push({ path, status: 'U' })
    } else {
      // A renamed or copied file is followed by its old name.
      const hasOldName = /[RC]/.test(inIndex + onDisk)
      const from = hasOldName ? entries.shift() : undefined
      if (inIndex !== ' ') staged.push(describe(path, inIndex, from))
      if (onDisk !== ' ') unstaged.push(describe(path, onDisk, from))
    }
  }

  return { staged, unstaged }
}

function describe(path, status, oldName) {
  const isMoved = status === 'R' || status === 'C'
  return isMoved ? { path, status, from: oldName } : { path, status }
}

function isConflict(inIndex, onDisk) {
  return inIndex === 'U' || onDisk === 'U' || ['AA', 'DD'].includes(inIndex + onDisk)
}

/** The same list with `added` and `removed`, the numbers of changed lines. */
export async function statusWithCounts(root) {
  const [files, stagedCounts, unstagedCounts] = await Promise.all([
    status(root),
    countLines(root, ['--cached']),
    countLines(root, []),
  ])

  for (const file of files.staged) {
    Object.assign(file, stagedCounts.get(file.path))
  }
  for (const file of files.unstaged) {
    const counts = file.status === '?' ? await countNewFile(join(root, file.path)) : unstagedCounts.get(file.path)
    Object.assign(file, counts)
  }
  return files
}

async function countLines(root, options) {
  const output = await git(root, ['diff', '--numstat', '-z', '--no-ext-diff', '--no-renames', ...options])
  const counts = new Map()

  for (const entry of output.split('\0')) {
    const [added, removed, ...path] = entry.split('\t')
    const isText = added !== '-' // binary files have no counts
    if (path.length > 0 && isText) {
      counts.set(path.join('\t'), { added: Number(added), removed: Number(removed) })
    }
  }
  return counts
}

// Git does not count lines of untracked files. The panel asks every few seconds, so each file is read
// once and then again only after it changed.
const newFileCounts = new Map() // file -> { changedAt, counts }

async function countNewFile(file) {
  try {
    const { mtimeMs: changedAt, size } = await stat(file)
    if (size > MAX_COUNTED_FILE) return null

    const known = newFileCounts.get(file)
    if (known?.changedAt === changedAt) return known.counts

    const counts = countText(await readFile(file))
    newFileCounts.set(file, { changedAt, counts })
    return counts
  } catch {
    return null // a folder, or the file is already gone
  }
}

function countText(bytes) {
  const isBinary = bytes.includes(0)
  if (isBinary) return null

  const lines = bytes.toString('latin1').split('\n')
  if (lines.at(-1) === '') lines.pop()
  return { added: lines.length, removed: 0 }
}

// ---- Whole files and folders

export async function stageFile(root, path) {
  await git(root, ['add', '-A', '--', path])
}

/** Stages everything in a folder; '' is the whole repository. */
export async function stageFolder(root, folder) {
  const { unstaged } = await status(root)
  const conflict = unstaged.find((file) => file.status === 'U' && isInFolder(file.path, folder))

  // `git add` would mark the conflict as resolved, with the <<<< markers still in the file.
  if (conflict) fail('conflict', `Resolve the conflict first: ${conflict.path}`)

  await stageFile(root, folder || '.')
}

function isInFolder(path, folder) {
  return folder === '' || path.startsWith(folder + '/')
}

/** Unstages a file or a folder. The files on disk stay as they are. */
export async function unstage(root, path) {
  if (await hasCommits(root)) {
    await git(root, ['restore', '--staged', '--', path])
  } else {
    // Before the first commit there is nothing to restore from, so the file just leaves the index.
    await git(root, ['rm', '--cached', '-r', '--force', '--quiet', '--', path])
  }
}

async function hasCommits(root) {
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    return true
  } catch {
    return false
  }
}
