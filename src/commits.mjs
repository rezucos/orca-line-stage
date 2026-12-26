// What is committed on the branch, but not pushed yet.
import { countLines, describe, git } from './git.mjs'

// Orca refuses answers over 1 MiB, and nobody reads so many files in a sidebar.
const MAX_FILES = 2000

/** Files changed by the commits that are not pushed: { files, count }. A very long list is cut. */
export async function committedFiles(root) {
  const commits = await localCommits(root)
  const files = commits ? await changedFiles(root, commits) : []
  return { files: files.slice(0, MAX_FILES), count: files.length }
}

/**
 * The commits that are not pushed lie between { from, to }. Null when there are none. `base` is there
 * only when the base of the branch, for example "main", was merged into it. See readFiles.
 */
export async function localCommits(root) {
  const head = await findCommit(root, 'HEAD')
  const { baseRef, pushedRef } = await findRefs(root)
  const base = baseRef && (await commonCommit(root, baseRef, 'HEAD')) // where the branch begins
  const pushed = pushedRef && (await commonCommit(root, pushedRef, 'HEAD')) // the last pushed commit

  // Without anything on a server there is nothing to compare with.
  if (!base && !pushed) return null

  const start = base && pushed ? await commonCommit(root, base, pushed) : pushed
  // After a rebase the pushed commits are not in the branch any more, so all of it is local again.
  const isRebased = start === pushed
  // After merging the base into the branch, its changes would look like ours.
  const isBaseMerged = !isRebased && start !== base

  const from = (isRebased && base) || pushed || base
  return from === head ? null : { from, to: head, base: isBaseMerged ? base : null }
}

/** Finds the branch this one began from, and the one it is pushed to. Each can be null. */
async function findRefs(root) {
  const branch = await tryGit(root, ['symbolic-ref', '--quiet', '--short', 'HEAD']) // null for a detached HEAD
  const config = (name) => branch && tryGit(root, ['config', '--get', `branch.${branch}.${name}`])
  const [orcaBase, remote, upstream] = await Promise.all([
    config('base'), // Orca writes it when it makes a worktree
    config('remote'),
    findRef(root, '@{upstream}'),
  ])

  const baseRef =
    (orcaBase && (await findRef(root, orcaBase))) ||
    (await findRef(root, 'refs/remotes/origin/HEAD')) ||
    (await findRef(root, 'refs/remotes/origin/main')) ||
    (await findRef(root, 'refs/remotes/origin/master'))

  const sameName = branch && (await findRef(root, `refs/remotes/${remote || 'origin'}/${branch}`))
  // Until a branch is pushed its upstream is often the base. That is right too: the rest is not pushed.
  return { baseRef, pushedRef: sameName || upstream }
}

/** Full name of a branch, or null when there is no such one. */
function findRef(root, name) {
  return tryGit(root, ['rev-parse', '--verify', '--quiet', '--symbolic-full-name', '--end-of-options', name])
}

function findCommit(root, name) {
  return tryGit(root, ['rev-parse', '--verify', '--quiet', name])
}

function commonCommit(root, one, other) {
  return tryGit(root, ['merge-base', one, other])
}

/** Output of a git command that fails when there is nothing to find; then it is null. */
async function tryGit(root, args) {
  try {
    return (await git(root, args)).trim() || null
  } catch {
    return null
  }
}

// ---- Files

// The panel asks every few seconds, but between the same commits nothing changes.
const knownFiles = new Map() // commits -> files

async function changedFiles(root, { from, to, base }) {
  const key = [root, from, to, base].join(' ')
  if (!knownFiles.has(key)) {
    if (knownFiles.size > 50) knownFiles.clear()
    knownFiles.set(key, await readFiles(root, from, to, base))
  }
  return knownFiles.get(key)
}

async function readFiles(root, from, to, base) {
  const [output, counts, ownCounts] = await Promise.all([
    git(root, ['diff', '--name-status', '-z', '--no-ext-diff', '--find-renames', from, to]),
    countLines(root, [from, to]),
    base ? countLines(root, [base, to]) : null,
  ])

  const files = []
  const entries = output.split('\0')
  while (entries.length > 1) {
    // An entry is the letter and the path. A renamed file has the old path before the new one.
    const status = entries.shift()[0]
    const oldName = status === 'R' ? entries.shift() : null
    const path = entries.shift()
    files.push({ ...describe(path, status, oldName), ...counts.get(path)?.lines })
  }
  // A file that is the same as in the base only came with the merge.
  return ownCounts ? files.filter((file) => ownCounts.has(file.path)) : files
}
