// The "+" and "−" buttons beside the code: one for each block of changes, or one for the selected lines.
import { monaco } from '../vendor/monaco.js'
import { changesInLines } from './changes.mjs'
import { diffEditor, newSide, oldSide, sideOfButtons } from './diff-editor.mjs'

const BUTTON_SIZE = 16 // the same as in style.css

let blocks = []
let isStaged = false // whether the lines on screen are staged, so the buttons unstage them
let onClick = () => {}

/** `callback` gets the ids of the lines a pressed button stands for. */
export function onStageButton(callback) {
  onClick = callback
}

export function setButtonsFor(newBlocks, side) {
  blocks = newBlocks
  isStaged = side === 'staged'
  redraw()
}

// ---- Drawing

const layers = new Map([
  [oldSide, addLayer(oldSide)],
  [newSide, addLayer(newSide)],
])

function addLayer(editor) {
  const layer = document.createElement('div')
  layer.className = 'stage-buttons'
  editor.getContainerDomNode().append(layer)
  return layer
}

/** Draws the buttons again before the next frame, however many times it is called until then. */
let isRedrawPlanned = false
export function redraw() {
  if (isRedrawPlanned) return
  isRedrawPlanned = true
  requestAnimationFrame(() => {
    isRedrawPlanned = false
    draw()
  })
}

function draw() {
  for (const layer of layers.values()) layer.replaceChildren()
  if (!newSide.getModel()) return

  const selection = selectedChanges()
  for (const block of blocks) {
    const ids = [...block.oldIds, ...block.newIds]
    const isSelected = selection?.ids.some((id) => ids.includes(id))
    if (!isSelected) addButton(newSide, placeOfBlock(block), ids, 'This Change')
  }
  if (selection) {
    const button = addButton(selection.editor, selection.place, selection.ids, 'Selected Lines')
    button?.classList.add('for-selection')
  }
}

/** Top and bottom of a block in pixels, together with its removed lines or the empty space for them. */
function placeOfBlock(block) {
  const lineCount = newSide.getModel().getLineCount()
  const lineAfter = block.newStart + block.newIds.length

  const top = block.newStart === 1 ? 0 : newSide.getBottomForLineNumber(block.newStart - 1)
  const bottom = lineAfter <= lineCount ? newSide.getTopForLineNumber(lineAfter) : newSide.getBottomForLineNumber(lineCount)
  return { top, bottom: Math.max(top + 1, bottom) }
}

function addButton(editor, { top, bottom }, ids, what) {
  const buttonSide = editor === newSide ? sideOfButtons : editor
  const { glyphMarginLeft, glyphMarginWidth, height } = buttonSide.getLayoutInfo()
  const lineHeight = editor.getOption(monaco.editor.EditorOption.lineHeight)
  const scrollTop = editor.getScrollTop()

  const isVisible = bottom > scrollTop && top < scrollTop + height
  if (!isVisible) return null

  // While a part of a long block is on screen, its button is too.
  const lastTop = bottom - lineHeight
  const buttonTop = Math.max(top, Math.min(scrollTop, lastTop)) - scrollTop

  const button = document.createElement('button')
  button.className = 'stage-button'
  button.title = `${isStaged ? 'Unstage' : 'Stage'} ${what}`
  button.style.left = `${glyphMarginLeft + glyphMarginWidth - BUTTON_SIZE}px`
  button.style.top = `${buttonTop + (lineHeight - BUTTON_SIZE) / 2}px`

  const icon = document.createElement('i')
  icon.className = `codicon codicon-${isStaged ? 'remove' : 'add'}`
  button.append(icon)

  button.onmousedown = (event) => event.preventDefault() // otherwise the selection would be lost
  button.onclick = () => onClick(ids)
  layers.get(buttonSide).append(button)
  return button
}

// ---- Selection

let lastUsedSide = newSide

/** The changes in the selected lines, or null when there are none. */
function selectedChanges() {
  const editor = lastUsedSide
  const selection = editor.getSelection()
  if (!selection || selection.isEmpty()) return null

  const first = selection.startLineNumber
  // A selection up to the very start of a line does not take that line.
  const last = selection.endColumn === 1 ? selection.endLineNumber - 1 : selection.endLineNumber

  const ids = changesInLines(blocks, editor === oldSide ? 'old' : 'new', first, last)
  if (ids.length === 0) return null

  const place = { top: editor.getTopForLineNumber(first), bottom: editor.getBottomForLineNumber(last) }
  return { editor, ids, place }
}

for (const editor of [oldSide, newSide]) {
  editor.onDidChangeCursorSelection(({ selection }) => {
    if (!selection.isEmpty()) lastUsedSide = editor
    redraw()
  })
  editor.onDidScrollChange(redraw)
  editor.onDidLayoutChange(redraw)
  editor.onDidContentSizeChange(redraw)
}
diffEditor.onDidUpdateDiff(redraw)
