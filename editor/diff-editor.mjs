// The diff editor itself: Monaco, the editor of VS Code.
//
// Monaco normally compares the two texts on its own. Here it gets the changes that git found, so that
// a "+" button stages exactly the lines that are coloured.
import { DetailedLineRangeMapping, LineRange, linesDiffComputers, monaco, RangeMapping, StandaloneServices } from '../vendor/monaco.js'

// ---- Giving Monaco the changes from git

const blocksOfText = new WeakMap() // the model of a new text -> its blocks of changes

const changesFromGit = {
  onDidChange: () => ({ dispose() {} }),
  dispose() {},
  async computeDiff(oldModel, newModel) {
    const blocks = blocksOfText.get(newModel) ?? []
    const isDisposed = oldModel.isDisposed() || newModel.isDisposed()
    const changes = isDisposed ? [] : blocks.map((block) => toMonacoChange(block, oldModel, newModel))
    return { changes, identical: changes.length === 0, quitEarly: false, moves: [] }
  },
}

// Has to run before anything else uses Monaco: later it does not let its services be replaced.
StandaloneServices.initialize({
  diffProviderFactoryService: { createDiffProvider: () => changesFromGit },
})

function toMonacoChange(block, oldModel, newModel) {
  const oldRange = LineRange.ofLength(block.oldStart, block.oldIds.length)
  const newRange = LineRange.ofLength(block.newStart, block.newIds.length)
  const isReplaced = !oldRange.isEmpty && !newRange.isEmpty
  const changedCharacters = isReplaced ? compareCharacters(oldModel, oldRange, newModel, newRange) : []
  return new DetailedLineRangeMapping(oldRange, newRange, changedCharacters)
}

/** Finds the changed characters inside replaced lines, the ones with the brighter colour. */
function compareCharacters(oldModel, oldRange, newModel, newRange) {
  const oldLines = oldRange.mapToLineArray((line) => oldModel.getLineContent(line))
  const newLines = newRange.mapToLineArray((line) => newModel.getLineContent(line))
  const options = { ignoreTrimWhitespace: false, maxComputationTimeMs: 200, computeMoves: false }
  const { changes } = linesDiffComputers.getDefault().computeDiff(oldLines, newLines, options)

  // The result counts lines from the start of the block, Monaco wants them from the start of the file.
  return changes
    .flatMap((change) => change.innerChanges ?? [])
    .map(({ originalRange, modifiedRange }) => new RangeMapping(
      moveDown(originalRange, oldRange.startLineNumber - 1),
      moveDown(modifiedRange, newRange.startLineNumber - 1),
    ))
}

function moveDown(range, lines) {
  return new monaco.Range(range.startLineNumber + lines, range.startColumn, range.endLineNumber + lines, range.endColumn)
}

// ---- The editor

export const diffEditor = monaco.editor.createDiffEditor(document.getElementById('editor'), {
  automaticLayout: true,
  readOnly: true,
  domReadOnly: true,
  glyphMargin: true, // the place for the "+" buttons
  lineDecorationsWidth: 26, // the place for the signs + and −, with a gap before the code
  minimap: { enabled: false },
  scrollBeyondLastLine: false,
  renderMarginRevertIcon: false,
  renderGutterMenu: false,
  useInlineViewWhenSpaceIsLimited: false, // the person chooses the view
  unusualLineTerminators: 'off',
  unicodeHighlight: { ambiguousCharacters: false, invisibleCharacters: false },
  // These need a web worker, which we do not have.
  links: false,
  colorDecorators: false,
  occurrencesHighlight: 'off',
})
export const oldSide = diffEditor.getOriginalEditor()
export const newSide = diffEditor.getModifiedEditor()

/**
 * Chooses what is on screen: 'side-by-side', 'inline' or 'plain', a file without changes.
 *
 * In the inline view Monaco puts the numbers of the old side to the left of the new side. The buttons
 * go before both of them, so there the old side has the place for them.
 */
export function setView(view) {
  diffEditor.updateOptions({ renderSideBySide: view === 'side-by-side' })
  oldSide.updateOptions({ glyphMargin: view !== 'plain', lineNumbers: view === 'plain' ? 'off' : 'on' })
  newSide.updateOptions({ glyphMargin: view === 'side-by-side' })
  sideOfButtons = view === 'inline' ? oldSide : newSide
}

/** The side where the buttons of the new side are drawn. */
export let sideOfButtons = newSide

export function setFont(font) {
  diffEditor.updateOptions({
    fontFamily: font.cssFontFamily,
    fontSize: font.fontSize,
    fontWeight: font.fontWeight,
    fontLigatures: font.fontLigatures,
    lineHeight: font.lineHeight,
  })
}

let shown = null // { viewModel, oldModel, newModel }

/** Shows a diff read by `readDiff`. With `keepScroll` the view stays where it is. */
export async function showDiff({ oldText, newText, blocks }, language, { keepScroll }) {
  const oldModel = monaco.editor.createModel(oldText, language)
  const newModel = monaco.editor.createModel(newText, language)
  blocksOfText.set(newModel, blocks)
  colourRemovedLines(oldModel, blocks)

  const viewModel = diffEditor.createViewModel({ original: oldModel, modified: newModel })
  await viewModel.waitForDiff()

  fitLineNumbers(Math.max(oldModel.getLineCount(), newModel.getLineCount()))

  const scrollTop = newSide.getScrollTop()
  const scrollLeft = newSide.getScrollLeft()
  diffEditor.setModel(viewModel)
  if (keepScroll) scrollBothSides({ scrollTop, scrollLeft })
  else diffEditor.revealFirstDiff()

  shown?.viewModel.dispose()
  shown?.oldModel.dispose()
  shown?.newModel.dispose()
  shown = { viewModel, oldModel, newModel }
}

/** Keeps an empty place of one digit before the longest number, so that the two columns do not touch. */
function fitLineNumbers(lineCount) {
  const lineNumbersMinChars = Math.max(4, String(lineCount).length + 1)
  oldSide.updateOptions({ lineNumbersMinChars })
  newSide.updateOptions({ lineNumbersMinChars })
}

/** The inline view copies the colours of removed lines only once, so they have to be ready by then. */
function colourRemovedLines(oldModel, blocks) {
  const lastBlock = blocks.findLast((block) => block.oldIds.length > 0)
  if (!lastBlock) return

  const lastLine = lastBlock.oldStart + lastBlock.oldIds.length - 1
  const isQuick = lastLine <= 5000
  if (isQuick) oldModel.tokenization.forceTokenization(lastLine)
}

/**
 * A side with little text, such as the old side of a new file, cannot scroll far until Monaco adds the
 * empty space beside the lines of the other side. That takes it a moment, so we try for a few frames.
 */
function scrollBothSides(position, framesLeft = 10) {
  const model = newSide.getModel()
  newSide.setScrollPosition(position, monaco.editor.ScrollType.Immediate)
  oldSide.setScrollPosition(position, monaco.editor.ScrollType.Immediate)

  const isDone = oldSide.getScrollTop() === newSide.getScrollTop()
  if (isDone || framesLeft === 0) return
  requestAnimationFrame(() => {
    if (newSide.getModel() === model) scrollBothSides(position, framesLeft - 1)
  })
}
