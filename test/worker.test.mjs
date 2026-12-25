import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import activate from '../src/worker.mjs'
import { git } from '../src/git.mjs'

let top // folder with everything a test makes
let orca // a stand-in for Orca, see startWorker

beforeEach(() => {
  top = realpathSync(mkdtempSync(join(tmpdir(), 'line-stage-')))
  orca = startWorker()
})
afterEach(() => rmSync(top, { recursive: true }))

/** Runs the worker with a stand-in for Orca that remembers what the worker asked for. */
function startWorker() {
  const handlers = {}
  const state = {
    workspaces: [],
    context: null, // the workspace the person is in
    calls: [], // [name, input] of the calls to Orca
    posts: [], // [name, message] of the messages to the pages
    request: async (name, input = {}) => handlers[name](input),
  }
  activate({
    panels: {
      handle: (name, handler) => { handlers[name] = handler },
      post: (name, message) => state.posts.push([name, message]),
    },
    host: {
      async call(name, input) {
        state.calls.push([name, input])
        if (name === 'workspace.readContext') return state.context
        if (name === 'workspace.list') return { workspaces: state.workspaces }
        if (name === 'editor.open') return {}
        throw new Error(`Unknown call ${name}`)
      },
    },
  })
  return state
}

/** Makes a repository with "a.txt" staged and then changed, and opens it as a workspace. */
async function openRepo(id = 'repo') {
  const root = join(top, id)
  mkdirSync(root)
  await git(root, ['init', '-q', '-b', 'main'])
  writeFileSync(join(root, 'a.txt'), 'one\ntwo\n')
  await git(root, ['add', '.'])
  writeFileSync(join(root, 'a.txt'), 'ONE\ntwo\nthree\n')
  addWorkspace({ id, name: id, path: root, hostId: 'local' })
  return root
}

function addWorkspace(workspace) {
  orca.workspaces.push(workspace)
  orca.context = { workspaceId: workspace.id }
}

const indexText = (root, path) => git(root, ['show', `:${path}`])
const stagedPaths = async (root) => (await git(root, ['ls-files'])).split('\n').filter(Boolean)
const listCount = () => orca.calls.filter(([name]) => name === 'workspace.list').length

// ---- Workspaces

test('gives the changed files of the workspace the person is in', async () => {
  const root = await openRepo()
  const answer = await orca.request('status')
  assert.deepEqual(answer, {
    workspaceId: 'repo',
    root,
    name: 'repo',
    staged: [{ path: 'a.txt', status: 'A', added: 2, removed: 0 }],
    unstaged: [{ path: 'a.txt', status: 'M', added: 2, removed: 1 }],
  })

  orca.context.displayName = 'My repo'
  assert.equal((await orca.request('status')).name, 'My repo')
})

test('lists the workspaces of Orca only when it meets an unknown one', async () => {
  await openRepo('a')
  await openRepo('b')
  for (const id of ['a', 'b', 'a', 'b']) {
    orca.context = { workspaceId: id }
    assert.equal((await orca.request('status')).workspaceId, id)
  }
  assert.equal(listCount(), 1)

  await openRepo('c')
  assert.equal((await orca.request('status')).workspaceId, 'c')
  assert.equal(listCount(), 2)
})

test('finds a workspace again after its folder moved', async () => {
  await openRepo('a')
  await orca.request('status')
  const root = await openRepo('b')
  rmSync(join(top, 'a'), { recursive: true })
  orca.workspaces = [{ id: 'a', name: 'a', path: root }] // without hostId it is on this computer too
  orca.context = { workspaceId: 'a' }
  assert.equal((await orca.request('status')).root, root)
})

test('says why there is nothing to show', async () => {
  const problem = (code, message) => assert.rejects(orca.request('status'), { code, message })
  await problem('no_workspace', /Open a workspace/)
  orca.context = {}
  await problem('no_workspace', /Open a workspace/)
  orca.context = { workspaceId: 'gone' }
  await problem('no_workspace', /Cannot find/)

  addWorkspace({ id: 'plain', name: 'plain', path: top, hostId: 'local' })
  await problem('no_repo', /is not inside a Git repository/)

  const path = await openRepo()
  addWorkspace({ id: 'remote', name: 'remote', path, hostId: 'ssh-1' })
  await problem('remote_workspace', /on this computer/)
})

test('changes nothing when the person has switched to another repository', async () => {
  const root = await openRepo('a')
  await openRepo('b')
  await assert.rejects(orca.request('stageFile', { root, path: 'a.txt' }), { code: 'repo_changed', message: /workspace changed/ })
  assert.equal(await indexText(root, 'a.txt'), 'one\ntwo\n')
  assert.deepEqual(orca.posts, [])
})

// ---- The diff tab

test('opens the diff tab through a file that git does not see', async () => {
  const root = await openRepo()
  const target = { root, path: 'a.txt', side: 'staged' }
  for (let time = 0; time < 2; time++) assert.deepEqual(await orca.request('openDiff', target), { ok: true })

  const file = join(root, '.line-stage', 'Diff.linestage')
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), target)
  assert.deepEqual(orca.calls.at(-1), ['editor.open', { workspaceId: 'repo', path: '.line-stage/Diff.linestage' }])
  assert.deepEqual(orca.posts.at(-1), ['target', target])
  assert.doesNotMatch(await git(root, ['status', '--short', '-uall']), /line-stage/)
})

/** Loads a diff the way the tab does. */
async function loadDiff(target) {
  const { version, partCount } = await orca.request('diff', target)
  const parts = []
  for (let part = 0; part < partCount; part++) parts.push(await orca.request('diffPart', { version, part }))
  return { version, parts, diff: JSON.parse(parts.join('')) }
}

test('sends a diff once and then only when it changed', async () => {
  const root = await openRepo()
  const target = { root, path: 'a.txt', side: 'unstaged' }
  const { version, diff } = await loadDiff(target)
  assert.equal(diff.version, version)
  assert.deepEqual(diff.lines, ['-one', '+ONE', ' two', '+three'])

  assert.deepEqual(await orca.request('diff', { ...target, shownVersion: version }), { unchanged: true })
  writeFileSync(join(root, 'a.txt'), 'new\n')
  const next = await orca.request('diff', { ...target, shownVersion: version })
  assert.notEqual(next.version, version)
  assert.equal(next.partCount, 1)
})

test('sends a long diff in parts that Orca accepts', async () => {
  const root = await openRepo()
  const longLine = 'x'.repeat(600_000)
  writeFileSync(join(root, 'long.txt'), longLine + '\n')
  const { parts, diff } = await loadDiff({ root, path: 'long.txt', side: 'unstaged' })
  assert.deepEqual(diff.lines, ['+' + longLine])
  assert.equal(parts.length, 3)
  assert.ok(parts.every((part) => part.length <= 250_000))
})

test('refuses a diff that is too long', async () => {
  const root = await openRepo()
  writeFileSync(join(root, 'huge.txt'), 'x'.repeat(20_000_001))
  await assert.rejects(orca.request('diff', { root, path: 'huge.txt', side: 'unstaged' }), { code: 'too_large', message: /too large/ })
})

test('refuses a part of a diff it does not have', async () => {
  const refused = { code: 'stale_diff', message: /changed while/ }
  await assert.rejects(orca.request('diffPart', { version: 'x', part: 0 }), refused)
  const root = await openRepo()
  await orca.request('diff', { root, path: 'a.txt', side: 'unstaged' })
  await assert.rejects(orca.request('diffPart', { version: 'x', part: 0 }), refused)
})

// ---- Staging

test('stages the lines a button stands for and tells the pages', async () => {
  const root = await openRepo()
  const target = { root, path: 'a.txt', side: 'unstaged' }
  const { version } = await loadDiff(target)
  assert.deepEqual(await orca.request('applyLines', { ...target, lineIds: [3], version }), { ok: true })
  assert.equal(await indexText(root, 'a.txt'), 'one\ntwo\nthree\n')
  assert.deepEqual(orca.posts, [['changed', { root }]])
})

test('stages and unstages files, folders and everything', async () => {
  const root = await openRepo()
  mkdirSync(join(root, 'src'))
  writeFileSync(join(root, 'src', 'b.txt'), 'b\n')
  const after = async (name, path) => {
    await orca.request(name, { root, path })
    return stagedPaths(root)
  }
  assert.deepEqual(await after('unstageFile', 'a.txt'), [])
  assert.deepEqual(await after('stageFile', 'a.txt'), ['a.txt'])
  assert.deepEqual(await after('stageFolder', 'src'), ['a.txt', 'src/b.txt'])
  assert.deepEqual(await after('unstageFolder', 'src'), ['a.txt'])
  assert.deepEqual(await after('unstageFolder', ''), [])
  assert.deepEqual(await after('stageFolder', ''), ['a.txt', 'src/b.txt'])
  assert.ok(existsSync(join(root, 'src', 'b.txt')))
})
