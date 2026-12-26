// In the inline view the removed (red) lines are not text of the editor but pictures between its lines,
// and Monaco does not start a selection on them. This makes dragging from a red line work: the selection
// starts at the line next to it, and that is enough to take the change along.
import { monaco } from '../vendor/monaco.js'
import { newSide } from './diff-editor.mjs'

newSide.onMouseDown(({ target, event }) => {
  const { CONTENT_VIEW_ZONE, GUTTER_VIEW_ZONE } = monaco.editor.MouseTargetType
  const isBetweenLines = target.type === CONTENT_VIEW_ZONE || target.type === GUTTER_VIEW_ZONE
  if (!isBetweenLines || !event.leftButton) return

  const lineAbove = target.detail.positionBefore?.lineNumber ?? 0 // 0 at the top of the file
  const lineBelow = Math.min(lineAbove + 1, newSide.getModel().getLineCount())
  const startForDraggingDown = lineAbove === 0 ? new monaco.Position(1, 1) : endOfLine(lineAbove)
  const startForDraggingUp = endOfLine(lineBelow)
  const startY = event.browserEvent.clientY

  event.preventDefault()
  newSide.focus()
  newSide.setPosition(startForDraggingDown)

  const onMouseMove = ({ clientX, clientY }) => {
    const position = newSide.getTargetAtClientPoint(clientX, clientY)?.position
    if (!position) return
    const start = clientY < startY ? startForDraggingUp : startForDraggingDown
    newSide.setSelection(monaco.Selection.fromPositions(start, position))
    newSide.revealLine(position.lineNumber, monaco.editor.ScrollType.Immediate)
  }
  const onMouseUp = () => window.removeEventListener('mousemove', onMouseMove)
  window.addEventListener('mousemove', onMouseMove)
  window.addEventListener('mouseup', onMouseUp, { once: true })
})

function endOfLine(line) {
  return new monaco.Position(line, newSide.getModel().getLineMaxColumn(line))
}
