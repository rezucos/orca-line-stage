// Works out what is on screen from the lines of a diff: the two texts and the blocks of changes.
// Nothing here touches the page, so test/changes.test.mjs runs it in Node.

/**
 * Splits the lines of a diff into the old and the new text and finds the blocks of changes.
 *
 * A block is a group of changed lines that stand together. `oldIds` and `newIds` are the ids of its
 * removed and added lines, `oldStart` and `newStart` the line numbers (from 1) where it begins in
 * each text.
 */
export function readDiff(diffLines) {
  const oldText = []
  const newText = []
  const blocks = []
  let block = null

  diffLines.forEach((line, id) => {
    const sign = line[0]
    // Monaco would start a new line at a '\r' inside a line, and the line numbers would be wrong.
    const text = line.slice(1).replaceAll('\r', '␍') + '\n'

    if (sign === '\\') {
      // "\ No newline at end of file" is about the line before it.
      const signBefore = diffLines[id - 1][0]
      if (signBefore !== '+') removeLastNewline(oldText)
      if (signBefore !== '-') removeLastNewline(newText)
      return
    }
    if (sign === ' ') {
      block = null
      oldText.push(text)
      newText.push(text)
      return
    }

    if (!block) {
      block = { oldStart: oldText.length + 1, newStart: newText.length + 1, oldIds: [], newIds: [] }
      blocks.push(block)
    }
    if (sign === '-') {
      oldText.push(text)
      block.oldIds.push(id)
    } else {
      newText.push(text)
      block.newIds.push(id)
    }
  })

  return { oldText: oldText.join(''), newText: newText.join(''), blocks }
}

function removeLastNewline(lines) {
  lines.push(lines.pop().slice(0, -1))
}

/**
 * Ids of the changes in the lines `first`..`last`, selected on the 'old' or the 'new' side.
 *
 * In a replaced block the first old line and the first new line are one change, and so on, so
 * selecting one takes the other too.
 */
export function changesInLines(blocks, side, first, last) {
  return blocks.flatMap((block) => {
    const isNew = side === 'new'
    const start = isNew ? block.newStart : block.oldStart
    const ids = isNew ? block.newIds : block.oldIds
    const idsOnOtherSide = isNew ? block.oldIds : block.newIds

    if (ids.length === 0) {
      // The block has no lines on this side, it is between two of them. Both have to be selected.
      const lineBefore = Math.max(1, start - 1)
      return first <= lineBefore && last >= start ? idsOnOtherSide : []
    }

    const from = Math.max(0, first - start)
    const to = Math.min(ids.length, last - start + 1)
    if (from >= to) return []

    // If the other side is longer, the rest of it goes with the last line of this side.
    const toOnOtherSide = to === ids.length ? idsOnOtherSide.length : to
    return [...ids.slice(from, to), ...idsOnOtherSide.slice(from, toOnOtherSide)]
  })
}
