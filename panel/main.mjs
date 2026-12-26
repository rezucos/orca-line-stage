// The panel in the sidebar: the changed files of the workspace the person is in.
import { drawFileList } from './file-list.mjs'

const element = (id) => document.getElementById(id)

// Every workspace seen so far is remembered, so coming back to one shows its files at once.
const repos = new Map() // workspace id -> repo
let repo = newRepo('Loading…') // the one on screen

function newRepo(name) {
  return {
    name,
    root: null,
    staged: [],
    unstaged: [],
    committed: { files: [], count: 0 }, // not pushed yet; `files` can be cut, see src/commits.mjs
    problem: null, // why there is no list, for example "not inside a Git repository"
    isLoaded: false,
    openFile: null, // { path, side, from } of the file in the diff tab, see openFile below
    folded: new Set(['staged', 'committed']), // folded sections and folders
  }
}

function repoOfWorkspace(id, name) {
  if (!repos.has(id)) repos.set(id, newRepo(name))
  return repos.get(id)
}

// ---- Loading

let loading = null
let loadOnceMore = false

/** Reads the changed files. A call during another load makes it run once more. */
function load() {
  if (loading) {
    loadOnceMore = true
    return loading
  }
  loading = loadUntilDone().finally(() => {
    loading = null
  })
  return loading
}

async function loadUntilDone() {
  do {
    loadOnceMore = false
    await loadCurrentWorkspace()
  } while (loadOnceMore)
}

async function loadCurrentWorkspace() {
  const repoBefore = repo
  try {
    const { workspaceId, root, name, staged, unstaged, committed } = await orca.plugin.request('status', {}, { timeoutMs: 30_000 })
    const loaded = repoOfWorkspace(workspaceId, name)
    Object.assign(loaded, { root, name, staged, unstaged, committed, problem: null, isLoaded: true })

    // If the person switched meanwhile, this answer is only remembered.
    if (repo === repoBefore) repo = loaded
  } catch (error) {
    if (repo !== repoBefore) return
    Object.assign(repo, { root: null, staged: [], unstaged: [], committed: { files: [], count: 0 }, problem: error.message, isLoaded: true })
  }
  drawIfChanged()
}

// ---- Drawing

let drawn = null

/** Drawing resets the hover, so it is skipped when nothing is new. */
function drawIfChanged() {
  const { name, root, staged, unstaged, committed, problem, isLoaded } = repo
  const content = JSON.stringify({ name, root, staged, unstaged, committed, problem, isLoaded })
  if (content === drawn) return
  drawn = content
  draw()
}

function draw() {
  element('workspace').textContent = repo.problem ?? repo.name
  element('workspace').title = repo.root ?? ''

  if (repo.root) {
    drawFileList(element('files'), repo, actions)
  } else {
    const loadingText = document.createElement('div')
    loadingText.className = 'loading'
    loadingText.textContent = repo.isLoaded ? '' : 'Loading…'
    element('files').replaceChildren(loadingText)
  }
}

function showError(error) {
  element('error').hidden = !error
  element('error').textContent = error?.message ?? ''
}

// ---- What the person does

const actions = {
  // `from` is the old name of a renamed file. Without one it is null: Orca refuses undefined.
  openFile({ path, side, from = null }) {
    repo.openFile = { path, side, from }
    draw()
    send('openDiff', repo.openFile)
  },
  stage: (kind, { path, from = null }) => send(`stage${kind}`, { path, from }),
  unstage: (kind, { path, from = null }) => send(`unstage${kind}`, { path, from }),
  toggleFolded(key) {
    if (repo.folded.has(key)) repo.folded.delete(key)
    else repo.folded.add(key)
    draw()
  },
}

async function send(name, input) {
  try {
    await orca.plugin.request(name, { root: repo.root, ...input }, { timeoutMs: 60_000 })
    showError(null)
  } catch (error) {
    showError(error)
  }
  await load()
}

// ---- Start

element('refresh').onclick = load

orca.on('workspace.changed', ({ context }) => {
  if (context?.workspaceId) {
    const next = repoOfWorkspace(context.workspaceId, context.displayName)
    if (next !== repo) showError(null)
    repo = next
    drawIfChanged()
  }
  load()
})
orca.plugin.on('changed', load)

// Files change without us knowing, so look now and then.
setInterval(() => {
  if (document.visibilityState === 'visible') load()
}, 2500)
load()
