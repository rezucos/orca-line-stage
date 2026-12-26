// The diff tab: loads the diff of one file, shows it and stages what the person picks.
import { readDiff } from './changes.mjs'
import { diffEditor, setFont, setView, showDiff } from './diff-editor.mjs'
import { followOrcaTheme, setUpHighlighting } from './highlighting.mjs'
import { languageOf } from './languages.mjs'
import { onStageButton, redraw, setButtonsFor } from './stage-buttons.mjs'
import { drawPictures, svgsIn } from './preview.mjs'
import './select-removed-lines.mjs'

const element = (id) => document.getElementById(id)

let target = null // the file to show: { root, path, side, from: old name or null }, see fileDiff in src/diff.mjs
let shownTarget = null // the file on screen
let shownVersion = null // the version of its diff
let isInline = false
let hasChanges = true
let isBusy = false
let isLoadBroken = false // whether the error on screen is about loading, not about staging
let pictures = null // what can be seen instead of the code: { before, after }, lists of addresses
let hasCode = true // an image file has only pictures
let isPreview = false // whether the person wants pictures where there is code too

function request(name, input) {
  return orca.plugin.request(name, { ...target, ...input }, { timeoutMs: 60_000 })
}

// ---- Loading

function openTarget({ root, path, side, from = null }) {
  const isSame = target?.root === root && target.path === path && target.side === side && target.from === from
  if (!isSame) {
    target = { root, path, side, from }
    showHeader()
    showError(null)
    showMessage('Loading…')
  }
  return load()
}

let loading = null
let loadOnceMore = false

/** Loads the diff if it changed. A call during another load makes it run once more. */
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
    if (target) await loadTarget()
  } while (loadOnceMore)
}

async function loadTarget() {
  const loadedTarget = target
  const isReload = shownTarget === loadedTarget
  try {
    const diff = await fetchDiff(isReload ? shownVersion : null)
    const isStillWanted = target === loadedTarget
    if (!isStillWanted) return

    if (isLoadBroken) showError(null)
    isLoadBroken = false
    if (!diff) return

    await show(diff, isReload)
    shownTarget = loadedTarget
    shownVersion = diff.version
    showError(null)
  } catch (error) {
    if (target !== loadedTarget) return
    if (error.code === 'stale_diff') loadOnceMore = true
    // The tab stays open while the person is in another workspace. Then there is nothing to report.
    else if (error.code !== 'repo_changed') {
      isLoadBroken = true
      showError(error)
    }
  }
}

/** Returns null when the diff is still the one with `knownVersion`. */
async function fetchDiff(knownVersion) {
  const { unchanged, version, partCount } = await request('diff', { shownVersion: knownVersion })
  if (unchanged) return null

  let json = ''
  for (let part = 0; part < partCount; part++) {
    json += await request('diffPart', { version, part })
  }
  return JSON.parse(json)
}

async function show(diff, isReload) {
  element('old-name').textContent = diff.renamedFrom ? `← ${diff.renamedFrom}` : ''

  if (diff.images) {
    const { before, after } = diff.images
    setButtonsFor([], target.side)
    setHasChanges(diff.binary)
    setPictures({ before: before ? [before] : [], after: after ? [after] : [] }, false)
    if (diff.renamedFrom) showWholeFileButton()
    showMessage(null)
    return
  }

  const howToStage = isCommitted() ? '' : `: ${target.side === 'staged' ? 'unstage' : 'stage'} it as a whole`
  const reason =
    (diff.binary && `Binary file${howToStage}.`) ||
    (diff.conflict && 'Resolve the conflict in this file first.') ||
    (diff.lines.length === 0 && 'No changes, and no text to show.')
  if (reason) {
    setButtonsFor([], target.side)
    setHasChanges(true) // a binary file still has its button
    setPictures(null)
    showMessage(reason)
    return
  }

  const wasShown = element('message').hidden
  const changes = readDiff(diff.lines)
  const isXml = languageOf(target.path) === 'xml'
  showMessage(null)
  setHasChanges(changes.blocks.length > 0)
  const before = isXml && hasChanges ? svgsIn(changes.oldText) : []
  const after = isXml ? svgsIn(changes.newText) : []
  setPictures(before.length + after.length > 0 ? { before, after } : null)
  if (diff.renamedFrom) showWholeFileButton() // the new name can be staged
  await showDiff(changes, languageOf(target.path), { keepScroll: isReload && wasShown })
  setButtonsFor(isCommitted() ? [] : changes.blocks, target.side)
}

// ---- Staging

async function change(name, input) {
  if (isBusy || !target) return
  setBusy(true)
  let failure = null
  try {
    await request(name, input)
  } catch (error) {
    failure = error
  }
  await load()
  setBusy(false)
  if (failure) showError(failure)
}

onStageButton((lineIds) => change('applyLines', { lineIds, version: shownVersion }))

// ---- Page

function setBusy(value) {
  isBusy = value
  document.body.classList.toggle('busy', isBusy)
}

function showError(error) {
  element('error').hidden = !error
  element('error').textContent = error?.message ?? ''
}

function showMessage(text) {
  element('message').hidden = !text
  element('message').textContent = text ?? ''
}

function setIcon(button, name) {
  button.querySelector('.codicon').className = `codicon codicon-${name}`
}

const SIDE_NAMES = {
  unstaged: 'Working Tree',
  staged: 'Index',
  committed: 'Committed Local',
}

/** Committed changes are only to look at. */
const isCommitted = () => target.side === 'committed'

function showWholeFileButton() {
  element('whole-file').hidden = isCommitted()
}

function showHeader() {
  const isStaged = target.side === 'staged'
  const nameStart = target.path.lastIndexOf('/') + 1
  element('file-name').textContent = `${target.path.slice(nameStart)} (${SIDE_NAMES[target.side]})`
  element('folder').textContent = target.path.slice(0, nameStart)
  element('old-name').textContent = ''
  element('title').title = target.path

  const wholeFile = element('whole-file')
  wholeFile.title = isStaged ? 'Unstage Whole File' : 'Stage Whole File'
  setIcon(wholeFile, isStaged ? 'remove' : 'add')
}

/** A file without changes is shown once, not side by side with itself, and there is nothing to press. */
function setHasChanges(value) {
  hasChanges = value
  for (const id of ['previous', 'next', 'switch-view', 'whole-file']) element(id).hidden = !hasChanges
  if (hasChanges) showWholeFileButton()
  updateView()
}

function setPictures(newPictures, isCodeToo = true) {
  pictures = newPictures
  hasCode = isCodeToo
  if (pictures) drawPictures(element('preview'), pictures, hasChanges)
  updatePreview()
}

/** Shows the pictures or the code, with the header buttons that belong to it. */
function updatePreview() {
  const isShown = pictures !== null && (isPreview || !hasCode)
  element('preview').hidden = !isShown
  for (const id of ['previous', 'next', 'switch-view']) element(id).hidden = !hasChanges || isShown

  const button = element('switch-preview')
  button.hidden = pictures === null || !hasCode
  button.title = isPreview ? 'Show Code' : 'Show Preview'
  setIcon(button, isPreview ? 'code' : 'open-preview')
}

function updateView() {
  if (!hasChanges) setView('plain')
  else setView(isInline ? 'inline' : 'side-by-side')
}

function switchView(toInline) {
  isInline = toInline
  updateView()
  element('switch-view').title = isInline ? 'Switch to Side by Side View' : 'Switch to Inline View'
  setIcon(element('switch-view'), isInline ? 'split-horizontal' : 'list-flat')
  redraw()
}

element('previous').onclick = () => diffEditor.goToDiff('previous')
element('next').onclick = () => diffEditor.goToDiff('next')
element('whole-file').onclick = () => change(target.side === 'staged' ? 'unstageFile' : 'stageFile')
element('switch-preview').onclick = () => {
  isPreview = !isPreview
  updatePreview()
}
element('switch-view').onclick = () => {
  switchView(!isInline)
  orca.storage.set('inline', isInline).catch(showError)
}

function onKeyDown(event) {
  if (event.key !== 'F5' || !event.altKey) return
  event.preventDefault()
  diffEditor.goToDiff(event.shiftKey ? 'previous' : 'next')
}
window.addEventListener('keydown', onKeyDown, { capture: true })

// ---- Start

async function useOrcaFont() {
  try {
    setFont(await orca.host.call('editor.readTypography'))
  } catch (error) {
    console.warn('Using the default font:', error)
  }
}

async function useSavedView() {
  const isInlineSaved = await orca.storage.get('inline').catch(() => false)
  switchView(isInlineSaved === true)
}

await Promise.all([setUpHighlighting(), useOrcaFont(), useSavedView()])
orca.on('theme', followOrcaTheme)
orca.on('editor.typography.changed', setFont)

// The file open in this tab says which diff to show. The worker writes it, see src/worker.mjs.
orca.document.onDidChange((file) => {
  try {
    openTarget(JSON.parse(file.content.text))
  } catch {
    showMessage('Pick a file in the Line Stage panel.')
  }
})
orca.plugin.on('target', (newTarget) => {
  const isThisRepo = target?.root === newTarget.root // tabs of other workspaces hear this too
  if (isThisRepo) openTarget(newTarget)
})
orca.plugin.on('changed', ({ root }) => {
  if (target?.root === root) load()
})

// Files change without us knowing, so look now and then.
setInterval(() => {
  if (document.visibilityState === 'visible' && !isBusy) load()
}, 2500)
