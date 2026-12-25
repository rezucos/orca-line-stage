// Draws the Changes and Staged sections with their folders and files.
import { buildTree } from './tree.mjs'

const STATUS_CLASSES = {
  '?': 'is-new',
  A: 'is-new',
  C: 'is-new',
  M: 'is-modified',
  T: 'is-modified',
  D: 'is-deleted',
  R: 'is-renamed',
  U: 'is-conflict',
}

// Outlines of the Lucide icons, the set Orca uses.
const ICONS = {
  arrow: 'm6 9 6 6 6-6',
  folder: 'M4 20h16a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-8l-2-3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z',
  file: 'M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7z M14 2v6h6',
}

/**
 * Draws a repository into `container`. `repo` is described in main.mjs; `actions` are
 * { openFile(file), stage(kind, path), unstage(kind, path), toggleFolded(key) }, `kind` is 'File' or
 * 'Folder'.
 */
export function drawFileList(container, repo, actions) {
  const scrollTop = container.scrollTop
  container.replaceChildren()

  drawSection('Changes', repo.unstaged, 'unstaged')
  if (repo.staged.length > 0) drawSection('Staged', repo.staged, 'staged')

  container.scrollTop = scrollTop

  function drawSection(title, files, side) {
    const row = addRow('section', 0)
    row.append(text('name', title), text('count', files.length))
    if (files.length > 0) row.append(stageButton(side, 'Folder', '', 'All Files'))
    row.append(icon('arrow', 'arrow'))

    const isOpen = makeFoldable(row, side)
    if (isOpen) drawFolderContent(buildTree(files), side, 0)
  }

  function drawFolderContent(folder, side, depth) {
    for (const child of folder.folders) drawFolder(child, side, depth)
    for (const file of folder.files) drawFile(file, side, depth)
  }

  function drawFolder(folder, side, depth) {
    const row = addRow('folder', depth)
    row.title = folder.path
    row.append(
      icon('arrow', 'arrow'),
      icon('folder'),
      text('name', folder.name),
      stageButton(side, 'Folder', folder.path, 'Folder'),
      text('count', folder.fileCount),
    )

    const isOpen = makeFoldable(row, `${side}:${folder.path}`)
    if (isOpen) drawFolderContent(folder, side, depth + 1)
  }

  function drawFile(file, side, depth) {
    // Files in a folder stand under its icon, not under its arrow.
    const row = addRow('file', depth === 0 ? 0 : depth + 1)
    row.title = file.from ? `${file.from} → ${file.path}` : file.path

    const isOpenInTab = repo.openFile?.path === file.path && repo.openFile.side === side
    row.classList.toggle('open-in-tab', isOpenInTab)

    const statusClass = STATUS_CLASSES[file.status]
    row.append(icon('file', statusClass), text('name', file.name), stageButton(side, 'File', file.path, 'File'))
    if (file.added) row.append(text('added', `+${file.added}`))
    if (file.removed) row.append(text('removed', `−${file.removed}`))
    row.append(text(`letter ${statusClass}`, statusLetter(file.status)))

    row.onclick = () => actions.openFile({ path: file.path, side })
  }

  function addRow(kind, depth) {
    const row = document.createElement('div')
    row.className = `row ${kind}`
    row.style.paddingLeft = `${8 + depth * 14}px`
    container.append(row)
    return row
  }

  /** Clicking the row folds and unfolds it. Returns whether it is open now. */
  function makeFoldable(row, key) {
    const isFolded = repo.folded.has(key)
    row.classList.toggle('folded', isFolded)
    row.onclick = () => actions.toggleFolded(key)
    return !isFolded
  }

  function stageButton(side, kind, path, what) {
    const isStaged = side === 'staged'
    const button = document.createElement('button')
    button.textContent = isStaged ? '−' : '+'
    button.title = `${isStaged ? 'Unstage' : 'Stage'} ${what}`
    button.onclick = (event) => {
      event.stopPropagation() // the row itself opens or folds
      if (isStaged) actions.unstage(kind, path)
      else actions.stage(kind, path)
    }
    return button
  }
}

/** Letters as in Orca: a new file is "U" (untracked). In git "U" is a conflict, so that one is "!". */
function statusLetter(status) {
  if (status === '?') return 'U'
  if (status === 'U') return '!'
  return status
}

function text(className, content) {
  const element = document.createElement('span')
  element.className = className
  element.textContent = content
  return element
}

function icon(name, className = '') {
  const svgNamespace = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(svgNamespace, 'svg')
  svg.setAttribute('viewBox', '0 0 24 24')
  svg.setAttribute('class', className)

  const path = document.createElementNS(svgNamespace, 'path')
  path.setAttribute('d', ICONS[name])
  svg.append(path)
  return svg
}
