// Runs git: the list of changed files, and staging whole files and folders.
// Staging single lines is in diff.mjs.
import { execFile } from 'node:child_process'
import { copyFile, mkdtemp, readFile, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fail } from './errors.mjs'

const MAX_OUTPUT = 64 * 1024 * 1024
const MAX_COUNTED_FILE = 1024 * 1024

const GIT_ENV = {
  ...process.env,
  GIT_OPTIONAL_LOCKS: '0', // reading must not get in the way of git commands the person runs
  GIT_LITERAL_PATHSPECS: '1', // a file named `[id].ts` is a name, not a pattern
}

// Paths come through the input, because a command line has a limit.
const PATHS_FROM_INPUT = ['--pathspec-from-file=-', '--pathspec-file-nul']

/** Runs git and returns its raw output. `okCodes` are the exit codes that are not errors. */
export function gitBytes(cwd, args, { input, okCodes = [0], env } = {}) {
  return new Promise((resolve, reject) => {
    const options = { cwd, env: { ...GIT_ENV, ...env }, maxBuffer: MAX_OUTPUT, encoding: 'buffer' }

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
 * M, A, D, R..., '?' for an untracked file and 'U' for a conflict. A renamed file has its old name in
 * `from`.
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

  return { staged, unstaged: await joinRenamed(root, unstaged) }
}

function describe(path, status, oldName) {
  const isMoved = status === 'R' || status === 'C'
  return isMoved ? { path, status, from: oldName } : { path, status }
}

function isConflict(inIndex, onDisk) {
  return inIndex === 'U' || onDisk === 'U' || ['AA', 'DD'].includes(inIndex + onDisk)
}

/**
 * Git finds renamed files only in the index. On the disk such a file is a deleted one and an untracked
 * one, and here they become one renamed file. It may have changed too: git decides if they are similar.
 */
async function joinRenamed(root, unstaged) {
  const isDeleted = (file) => file.status === 'D'
  const isNew = (file) => file.status === '?' && !file.path.endsWith('/') // "name/" is a nested repository
  const newPaths = unstaged.filter(isNew).map((file) => file.path)
  if (newPaths.length === 0 || !unstaged.some(isDeleted)) return unstaged

  const renamed = await findRenamed(root, newPaths)
  const oldPaths = new Set([...renamed.values()].map((file) => file.from))
  return unstaged
    .filter((file) => !(isDeleted(file) && oldPaths.has(file.path)))
    .map((file) => renamed.get(file.path) ?? file)
}

/** Which of the new files are renamed ones: path -> file. */
async function findRenamed(root, newPaths) {
  const renamed = new Map()
  const folder = await mkdtemp(join(tmpdir(), 'line-stage-'))
  try {
    // Git compares only files it knows, so they are added to a copy of the index.
    const copy = join(folder, 'index')
    const index = (await git(root, ['rev-parse', '--git-path', 'index'])).trim()
    await copyFile(resolve(root, index), copy)
    const env = { GIT_INDEX_FILE: copy }
    await git(root, ['add', '--intent-to-add', ...PATHS_FROM_INPUT], { env, input: newPaths.join('\0') })

    const counts = await countLines(root, ['--diff-filter=R'], { env })
    for (const [path, { from, lines }] of counts) renamed.set(path, { path, status: 'R', from, ...lines })
  } catch {
    // A file may be gone by now. Then the list stays as it was, until the next look.
  } finally {
    await rm(folder, { recursive: true, force: true })
  }
  return renamed
}

/** The same list with `added` and `removed`, the numbers of changed lines. */
export async function statusWithCounts(root) {
  const [files, stagedCounts, unstagedCounts] = await Promise.all([
    status(root),
    countLines(root, ['--cached']),
    countLines(root, []),
  ])

  for (const file of files.staged) {
    Object.assign(file, stagedCounts.get(file.path)?.lines)
  }
  for (const file of files.unstaged) {
    const counts = file.status === '?' ? await countNewFile(join(root, file.path)) : unstagedCounts.get(file.path)?.lines
    Object.assign(file, counts)
  }
  return files
}

/** Numbers of changed lines: path -> { from, lines: { added, removed } }. Binary files have no `lines`. */
async function countLines(root, options, gitOptions) {
  const output = await git(root, ['diff', '--numstat', '-z', '--no-ext-diff', '--find-renames', ...options], gitOptions)
  const entries = output.split('\0')
  const counts = new Map()

  while (entries.length > 0) {
    const entry = entries.shift()
    if (entry === '') continue

    // An entry is "added removed path". For a renamed file the path is empty, and the old and the new
    // one follow.
    const [added, removed, ...pathParts] = entry.split('\t')
    let path = pathParts.join('\t')
    let from
    if (path === '') {
      from = entries.shift()
      path = entries.shift()
    }
    const isBinary = added === '-'
    const lines = isBinary ? undefined : { added: Number(added), removed: Number(removed) }
    counts.set(path, { from, lines })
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

/** `from` is the old name of a renamed file. */
export async function stageFile(root, path, from) {
  await stage(root, from ? [from, path] : [path])
}

/** Unstages a file. The file on disk stays as it is. */
export async function unstageFile(root, path, from) {
  await unstage(root, from ? [from, path] : [path])
}

/** Stages everything in a folder; '' is the whole repository. */
export async function stageFolder(root, folder) {
  const { unstaged } = await status(root)
  const files = unstaged.filter((file) => isInFolder(file.path, folder))

  // `git add` would mark the conflict as resolved, with the <<<< markers still in the file.
  const conflict = files.find((file) => file.status === 'U')
  if (conflict) fail('conflict', `Resolve the conflict first: ${conflict.path}`)

  await stage(root, allPaths(files))
}

export async function unstageFolder(root, folder) {
  const { staged } = await status(root)
  await unstage(root, allPaths(staged.filter((file) => isInFolder(file.path, folder))))
}

function isInFolder(path, folder) {
  return folder === '' || path.startsWith(folder + '/')
}

/** Paths of the files, and the old ones of those that were renamed: the two belong together. */
function allPaths(files) {
  return files.flatMap((file) => (file.status === 'R' ? [file.from, file.path] : [file.path]))
}

async function stage(root, paths) {
  if (paths.length === 0) return // without paths git would take everything
  await git(root, ['add', '--all', ...PATHS_FROM_INPUT], { input: paths.join('\0') })
}

async function unstage(root, paths) {
  if (paths.length === 0) return
  // Before the first commit there is nothing to restore from, so the files just leave the index.
  const command = (await hasCommits(root)) ? ['restore', '--staged'] : ['rm', '--cached', '-r', '--force', '--quiet']
  await git(root, [...command, ...PATHS_FROM_INPUT], { input: paths.join('\0') })
}

async function hasCommits(root) {
  try {
    await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])
    return true
  } catch {
    return false
  }
}
