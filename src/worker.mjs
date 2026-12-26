// The part of the plugin that runs in Node. It answers the requests of the panel and the diff tab.
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { committedFiles } from './commits.mjs'
import { applyLines, fileDiff } from './diff.mjs'
import { fail } from './errors.mjs'
import { repoRoot, stageFile, stageFolder, statusWithCounts, unstageFile, unstageFolder } from './git.mjs'

// Orca can open a tab only for a file inside the workspace. This small file tells the tab which diff to
// show. Its folder has a .gitignore of its own, so git does not see it.
const TAB_FOLDER = '.line-stage'
const TAB_FILE = 'Diff.linestage'

// Orca refuses answers over 1 MiB, so a diff is sent in parts. Sizes are in characters.
const PART_SIZE = 250_000
const MAX_DIFF_SIZE = 20_000_000

export default function activate(orca) {
  const workspaces = new Map() // id -> { id, name, path, hostId }, as Orca listed them

  async function findWorkspace(id) {
    // Orca needs about half a second to list many workspaces, so we ask only when we have to.
    const known = workspaces.get(id)
    if (known && existsSync(known.path)) return known

    const answer = await orca.host.call('workspace.list', {})
    workspaces.clear()
    for (const workspace of answer.workspaces) workspaces.set(workspace.id, workspace)
    return workspaces.get(id)
  }

  /** The workspace the person is in now, and the root of its repository. */
  async function currentRepo() {
    const context = await orca.host.call('workspace.readContext', {})
    if (!context?.workspaceId) fail('no_workspace', 'Open a workspace to see its changes.')

    const workspace = await findWorkspace(context.workspaceId)
    if (!workspace) fail('no_workspace', 'Cannot find the focused workspace.')

    const isLocal = !workspace.hostId || workspace.hostId === 'local'
    if (!isLocal) fail('remote_workspace', 'Only workspaces on this computer are supported.')

    const root = await repoRoot(workspace.path)
    if (!root) fail('no_repo', `${workspace.path} is not inside a Git repository.`)

    return { root, workspace, name: context.displayName || workspace.name }
  }

  /** The same, when a request is about a certain repository: the person may have switched since. */
  async function repoOf(request) {
    const repo = await currentRepo()
    if (request.root !== repo.root) fail('repo_changed', 'The workspace changed.')
    return repo
  }

  // ---- Reading. In a request about a file `from` is its old name, or null.

  orca.panels.handle('status', async () => {
    const { root, workspace, name } = await currentRepo()
    const [{ staged, unstaged }, committed] = await Promise.all([statusWithCounts(root), committedFiles(root)])
    return { workspaceId: workspace.id, root, name, staged, unstaged, committed }
  })

  orca.panels.handle('openDiff', async (request) => {
    const { root, workspace } = await repoOf(request)
    const target = { root, path: request.path, side: request.side, from: request.from ?? null }

    const folder = join(workspace.path, TAB_FOLDER)
    await mkdir(folder, { recursive: true })
    await writeFile(join(folder, '.gitignore'), '*\n')
    await writeFile(join(folder, TAB_FILE), JSON.stringify(target, null, 2) + '\n')

    await orca.host.call('editor.open', { workspaceId: workspace.id, path: `${TAB_FOLDER}/${TAB_FILE}` })
    orca.panels.post('target', target) // if the tab was open already, this switches it
    return { ok: true }
  })

  let lastDiff = null // { version, json }, kept for the requests of its other parts

  // `shownVersion` is the version of the diff the tab has, so an unchanged one is not sent again.
  orca.panels.handle('diff', async (request) => {
    const { root } = await repoOf(request)
    const diff = await fileDiff(root, request.path, request.side, request.from)
    if (diff.version === request.shownVersion) return { unchanged: true }

    const json = JSON.stringify(diff)
    if (json.length > MAX_DIFF_SIZE) fail('too_large', 'This diff is too large to show. Stage the file as a whole.')

    lastDiff = { version: diff.version, json }
    return { version: diff.version, partCount: Math.ceil(json.length / PART_SIZE) }
  })

  orca.panels.handle('diffPart', ({ version, part }) => {
    if (lastDiff?.version !== version) fail('stale_diff', 'The file changed while its diff was loading.')
    return lastDiff.json.slice(part * PART_SIZE, (part + 1) * PART_SIZE)
  })

  // ---- Staging

  function handleChange(name, change) {
    orca.panels.handle(name, async (request) => {
      const { root } = await repoOf(request)
      await change(root, request)
      orca.panels.post('changed', { root }) // the panel and the tab both reload
      return { ok: true }
    })
  }

  handleChange('applyLines', (root, { path, side, lineIds, version, from }) =>
    applyLines(root, path, side, lineIds, version, from),
  )
  handleChange('stageFile', (root, { path, from }) => stageFile(root, path, from))
  handleChange('unstageFile', (root, { path, from }) => unstageFile(root, path, from))
  handleChange('stageFolder', (root, { path }) => stageFolder(root, path))
  handleChange('unstageFolder', (root, { path }) => unstageFolder(root, path))
}
