// The diff tab in a real Chrome. Without Chrome these tests are skipped.
import { after, before, test } from 'node:test'
import assert from 'node:assert/strict'
import { appendFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../src/git.mjs'
import { findChrome, openBrowser, waitFor } from './browser.mjs'

const chrome = findChrome()
const options = { skip: chrome ? false : 'Chrome is not installed' }

// Not the sizes Monaco has by itself, so the tests see that the font of Orca is used.
const LINE = 21
const FONT = { cssFontFamily: 'monospace', fontSize: 14, fontWeight: 'normal', lineHeight: LINE, fontLigatures: false }

let repo
let browser

before(async () => {
  if (!chrome) return
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'line-stage-')))
  await git(repo, ['init', '-q', '-b', 'main'])
  browser = await openBrowser(chrome, repo)
})
after(async () => {
  await browser?.close()
  if (repo) rmSync(repo, { recursive: true })
})

const lines = (count) => Array.from({ length: count }, (_, i) => `const value${i + 1} = ${i + 1}`)
const textOf = (list) => list.join('\n') + '\n'
const indexText = (path) => git(repo, ['show', `:${path}`])

/** Opens the diff between two texts of a file. */
async function openDiff(path, staged, onDisk, { inline = false, side = 'unstaged' } = {}) {
  writeFileSync(join(repo, path), staged)
  await git(repo, ['add', path])
  writeFileSync(join(repo, path), onDisk)
  await openTab({ target: { root: repo, path, side }, isInlineSaved: inline })
}

async function openTab(settings) {
  await browser.open({ font: FONT, ...settings })
  const isLoaded = () => document.getElementById('switch-view').title !== '' && document.getElementById('message').textContent !== 'Loading…'
  await waitFor(() => browser.run(isLoaded).catch(() => false), 'the diff')
  await settle()
}

const pressHeaderButton = (id) => browser.run((_editor, buttonId) => document.getElementById(buttonId).click(), id)

/** Selects from the start of one line to a column of another. `side` is 'newSide' or 'oldSide'. */
async function select(firstLine, lastLine, endColumn, side = 'newSide') {
  await browser.run((editor, name, startLineNumber, endLineNumber, column) => {
    editor[name].focus()
    editor[name].setSelection({ startLineNumber, startColumn: 1, endLineNumber, endColumn: column })
  }, side, firstLine, lastLine, endColumn)
  await settle()
}

/** Waits until the page has drawn everything. */
const settle = () => browser.run(() => new Promise((resolve) => setTimeout(resolve, 250)))

/** Where things are on screen. Every box is { text, left, right, top }. */
function look() {
  return browser.run(({ oldSide, newSide }) => {
    const box = (element) => {
      const range = document.createRange()
      range.selectNodeContents(element)
      const { left, right, top, width } = range.getBoundingClientRect()
      return { text: element.textContent.trim(), left, right, top, width }
    }
    const boxes = (editor, selector) =>
      [...editor.getContainerDomNode().querySelectorAll(selector)].map(box).filter((item) => item.width > 0)
    const buttons = [...document.querySelectorAll('.stage-button')].map((button) => {
      const { left, right, top } = button.getBoundingClientRect()
      return { text: button.title, left, right, top, isForSelection: button.classList.contains('for-selection') }
    })
    const signs = [...newSide.getContainerDomNode().querySelectorAll('.insert-sign, .delete-sign')].map((sign) => {
      const { left, right, top, width } = sign.getBoundingClientRect()
      return { left, right, top, width, middleOfIcon: getComputedStyle(sign).justifyContent }
    })
    return {
      buttons: buttons.sort((a, b) => a.top - b.top),
      signs: signs.filter((sign) => sign.width > 0),
      oldNumbers: boxes(oldSide, '.line-numbers'),
      newNumbers: boxes(newSide, '.line-numbers'),
      code: boxes(newSide, '.view-lines:not(.line-delete) .view-line > span'),
      headerButtons: [...document.querySelectorAll('header button')].filter((button) => !button.hidden).map((button) => button.id),
      message: document.getElementById('message').hidden ? null : document.getElementById('message').textContent,
      error: document.getElementById('error').hidden ? '' : document.getElementById('error').textContent,
      newSideLeft: newSide.getContainerDomNode().getBoundingClientRect().left,
    }
  })
}

const leftmost = (items) => Math.min(...items.map((item) => item.left))
const rightmost = (items) => Math.max(...items.map((item) => item.right))
const middle = (button) => [(button.left + button.right) / 2, button.top + 8]

// ---- How it looks

test('inline: buttons, old numbers, new numbers, signs and code stand in columns', options, async () => {
  const changed = lines(20)
  changed[4] = 'const changed = 5'
  changed.splice(10, 0, 'const added = 1')
  await openDiff('a.js', textOf(lines(20)), textOf(changed), { inline: true })

  const { buttons, oldNumbers, newNumbers, signs, code } = await look()
  assert.deepEqual(buttons.map((button) => button.text), ['Stage This Change', 'Stage This Change'])
  assert.equal(signs.length, 3)
  assert.ok(leftmost(buttons) >= 0)
  assert.ok(rightmost(buttons) < leftmost(oldNumbers), 'buttons before the old numbers')
  assert.ok(rightmost(oldNumbers) + 5 < leftmost(newNumbers), 'a gap between the numbers')
  assert.ok(rightmost(newNumbers) <= leftmost(signs), 'signs after the numbers')
  assert.ok(signs.every((sign) => sign.middleOfIcon === 'center' && sign.width >= 20), 'space around the signs')
  assert.ok(rightmost(signs) <= leftmost(code), 'the code after the signs')

  const fifth = oldNumbers.find((number) => number.text === '5')
  assert.ok(Math.abs(buttons[0].top - fifth.top) < 5, 'a button stands at the first line of its change')
})

test('inline: numbers of a long file do not touch each other', options, async () => {
  const changed = lines(12_000)
  changed[11_990] = 'const changed = 1'
  await openDiff('long.js', textOf(lines(12_000)), textOf(changed), { inline: true })

  const { buttons, oldNumbers, newNumbers } = await look()
  assert.ok(newNumbers.some((number) => number.text === '11991'))
  assert.ok(rightmost(oldNumbers) + 5 < leftmost(newNumbers))
  assert.ok(rightmost(buttons) < leftmost(oldNumbers))
})

test('side by side: buttons stand before the numbers of the new side', options, async () => {
  await openDiff('a.js', 'one\ntwo\n', 'one\nTWO\n')
  const { buttons, oldNumbers, newNumbers, newSideLeft } = await look()
  assert.equal(buttons.length, 1)
  assert.ok(oldNumbers.length > 0 && rightmost(oldNumbers) < newSideLeft)
  assert.ok(leftmost(buttons) >= newSideLeft)
  assert.ok(rightmost(buttons) < leftmost(newNumbers))

  // There and back again.
  for (const isInline of [true, false]) {
    await pressHeaderButton('switch-view')
    await settle()
    const view = await look()
    assert.equal(leftmost(view.buttons) < view.newSideLeft, isInline)
  }
})

test('staging the last change leaves the plain file, and a new change brings the diff back', options, async () => {
  await openDiff('a.js', 'one\ntwo\n', 'one\nTWO\n')
  await pressHeaderButton('whole-file')
  await waitFor(async () => (await look()).headerButtons.length === 0, 'the plain file')
  await settle()

  const plain = await look()
  assert.equal(await indexText('a.js'), 'one\nTWO\n')
  assert.deepEqual([plain.message, plain.error], [null, ''])
  assert.deepEqual([plain.buttons, plain.signs, plain.oldNumbers], [[], [], []])
  assert.deepEqual(plain.code.map((line) => line.text), ['one', 'TWO'])
  assert.ok(leftmost(plain.newNumbers) < 60, 'no empty place for the old numbers')

  appendFileSync(join(repo, 'a.js'), 'three\n')
  await waitFor(async () => (await look()).buttons.length === 1, 'the new change')
  const back = await look()
  assert.deepEqual(back.headerButtons, ['previous', 'next', 'switch-view', 'whole-file'])
  assert.ok(back.oldNumbers.length > 0 && rightmost(back.oldNumbers) < back.newSideLeft)
})

test('a binary file has a message and the button for the whole file', options, async () => {
  await openDiff('data.bin', 'a\0b', 'a\0c')
  const { message, headerButtons, buttons } = await look()
  assert.equal(message, 'Binary file: stage it as a whole.')
  assert.ok(headerButtons.includes('whole-file'))
  assert.deepEqual(buttons, [])
})

// ---- What the buttons do

for (const inline of [false, true]) {
  const view = inline ? 'inline' : 'side by side'

  test(`${view}: a button stages its change`, options, async () => {
    await openDiff('a.js', 'a\nb\nc\nd\n', 'A\nb\nc\nD\n', { inline })
    const { buttons } = await look()
    await browser.click(...middle(buttons[1]))
    await waitFor(async () => (await look()).buttons.length === 1, 'the diff after staging')
    assert.equal(await indexText('a.js'), 'a\nb\nc\nD\n')
  })

  test(`${view}: selected lines get one button of their own`, options, async () => {
    await openDiff('a.js', 'a\nz\n', 'a\none\ntwo\nthree\nz\nlast\n', { inline })
    await browser.run(({ newSide }) => {
      newSide.focus()
      newSide.setSelection({ startLineNumber: 2, startColumn: 1, endLineNumber: 4, endColumn: 1 })
    })
    await settle()
    const { buttons } = await look()
    assert.deepEqual(buttons.map((button) => [button.text, button.isForSelection]), [['Stage Selected Lines', true], ['Stage This Change', false]])
    await browser.click(...middle(buttons[0]))
    await waitFor(async () => (await indexText('a.js')) !== 'a\nz\n', 'staging')
    assert.equal(await indexText('a.js'), 'a\none\ntwo\nz\n')
  })
}

test('on the staged side the buttons unstage', options, async () => {
  await openDiff('new.js', 'one\ntwo\n', 'one\ntwo\n', { side: 'staged', inline: true })
  await browser.run(({ newSide }) => newSide.setSelection({ startLineNumber: 2, startColumn: 1, endLineNumber: 2, endColumn: 4 }))
  await settle()
  const { buttons } = await look()
  assert.deepEqual(buttons.map((button) => button.text), ['Unstage Selected Lines'])
  await browser.click(...middle(buttons[0]))
  await waitFor(async () => (await indexText('new.js')) === 'one\n', 'unstaging')
})

test('inline: dragging from a removed line selects its change', options, async () => {
  await openDiff('a.js', 'a\nb\nc\nd\n', 'a\nB\nc\nd\n', { inline: true })
  const [red] = await browser.run(() =>
    [...document.querySelectorAll('.view-lines.line-delete')].map((line) => line.getBoundingClientRect().toJSON()).filter((line) => line.height > 0),
  )
  const from = { x: red.x + 5, y: red.y + 9 }
  await browser.drag(from, { x: from.x + 40, y: from.y + LINE })
  await settle()
  const { buttons } = await look()
  assert.deepEqual(buttons.map((button) => button.text), ['Stage Selected Lines'])
})

test('the button of a long change stays on screen while a part of it is', options, async () => {
  await openDiff('a.js', 'first\n', 'first\n' + textOf(lines(200)))
  await browser.run(({ newSide }) => newSide.setScrollTop(1000))
  await settle()
  const { buttons } = await look()
  assert.equal(buttons.length, 1)
  assert.ok(buttons[0].top >= 30 && buttons[0].top < 100)
})

// ---- Reading

test('staging far down keeps both sides where they were', options, async () => {
  const added = lines(300)
  await openDiff('a.js', 'first\nlast\n', textOf(['first', ...added, 'last']))
  const scroll = () => browser.run(({ oldSide, newSide }) => [oldSide.getScrollTop(), newSide.getScrollTop()])
  await browser.run(({ newSide }) => {
    newSide.setScrollTop(3000)
    newSide.setSelection({ startLineNumber: 165, startColumn: 1, endLineNumber: 165, endColumn: 5 })
  })
  await settle()
  assert.deepEqual(await scroll(), [3000, 3000])
  const button = (await look()).buttons.find((item) => item.isForSelection)
  await browser.click(...middle(button))
  await waitFor(async () => (await indexText('a.js')) !== 'first\nlast\n', 'staging')
  await settle()
  await settle()
  assert.deepEqual(await scroll(), [3000, 3000])
})

for (const inline of [false, true]) {
  test(`staging lines of a new file does not move it, ${inline ? 'inline' : 'side by side'}`, options, async () => {
    writeFileSync(join(repo, `new-${inline}.js`), textOf(lines(1500)))
    await openTab({ target: { root: repo, path: `new-${inline}.js`, side: 'unstaged', from: null }, isInlineSaved: inline })
    const scroll = () => browser.run(({ oldSide, newSide }) => [newSide.getScrollTop(), oldSide.getScrollTop()])
    await browser.run(({ newSide }) => newSide.setScrollTop(20_000))
    await select(960, 960, 5)
    const before = await scroll()
    assert.equal(before[0], 20_000)
    await browser.click(...middle((await look()).buttons.find((button) => button.isForSelection)))
    await waitFor(async () => (await indexText(`new-${inline}.js`).catch(() => '')) !== '', 'staging')
    await settle()
    await settle()
    assert.deepEqual(await scroll(), before)
  })
}

test('marks the selected text everywhere and searches for it', options, async () => {
  await openDiff('a.js', 'x\n', 'call(1)\ncall(2)\ncall(3)\n')
  await browser.run(({ newSide }) => {
    newSide.focus()
    newSide.setSelection({ startLineNumber: 1, startColumn: 1, endLineNumber: 1, endColumn: 5 })
  })
  const marks = () => browser.run(() => document.querySelectorAll('.selectionHighlight').length)
  await waitFor(async () => (await marks()) >= 2, 'the marks')

  await browser.press('f', 'KeyF', 70, 2) // 2 is Ctrl
  const search = () => browser.run(() => document.querySelector('.find-widget.visible textarea')?.value)
  await waitFor(async () => (await search()) === 'call', 'the search field')
})


test('goes through the changes with the arrows and the keys', options, async () => {
  const changed = lines(100)
  for (const line of [20, 50, 80]) changed[line - 1] = 'changed'
  await openDiff('a.js', textOf(lines(100)), textOf(changed))
  const line = () => browser.run(({ newSide }) => newSide.getPosition().lineNumber)
  const F5 = (modifiers) => browser.press('F5', 'F5', 116, modifiers)
  const ALT = 1
  const SHIFT = 8

  await browser.run(({ newSide }) => newSide.setPosition({ lineNumber: 1, column: 1 }))
  await pressHeaderButton('next')
  assert.equal(await line(), 20)
  await pressHeaderButton('next')
  assert.equal(await line(), 50)
  await pressHeaderButton('previous')
  assert.equal(await line(), 20)

  await browser.run(({ newSide }) => newSide.focus())
  await F5(ALT)
  assert.equal(await line(), 50)
  await F5(ALT)
  assert.equal(await line(), 80)
  await F5(ALT + SHIFT)
  assert.equal(await line(), 50)
  await browser.press('F4', 'F4', 115, ALT)
  assert.equal(await line(), 50)
})

// ---- The header

const header = () =>
  browser.run(() => {
    const button = (id) => {
      const { title, firstElementChild } = document.getElementById(id)
      return [title, firstElementChild.className]
    }
    return {
      name: document.getElementById('file-name').textContent,
      folder: document.getElementById('folder').textContent,
      wholeFile: button('whole-file'),
      switchView: button('switch-view'),
    }
  })

test('the header tells the file, the side and what the buttons do', options, async () => {
  mkdirSync(join(repo, 'src/app'), { recursive: true })
  await openDiff('src/app/a.js', 'one\n', 'two\n')
  assert.deepEqual(await header(), {
    name: 'a.js (Working Tree)',
    folder: 'src/app/',
    wholeFile: ['Stage Whole File', 'codicon codicon-add'],
    switchView: ['Switch to Inline View', 'codicon codicon-list-flat'],
  })

  await openDiff('b.js', 'one\n', 'one\n', { side: 'staged', inline: true })
  assert.deepEqual(await header(), {
    name: 'b.js (Index)',
    folder: '',
    wholeFile: ['Unstage Whole File', 'codicon codicon-remove'],
    switchView: ['Switch to Side by Side View', 'codicon codicon-split-horizontal'],
  })
  await pressHeaderButton('whole-file')
  await waitFor(async () => !(await git(repo, ['ls-files'])).split('\n').includes('b.js'), 'unstaging the file')
})

test('remembers the chosen view', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await pressHeaderButton('switch-view')
  assert.equal(await browser.run(() => window.orca.storage.get('inline')), true)
  await pressHeaderButton('switch-view')
  assert.equal(await browser.run(() => window.orca.storage.get('inline')), false)
})

// ---- Messages and errors

test('says why there is no diff', options, async () => {
  const messageOf = async (path, side) => {
    await openTab({ target: { root: repo, path, side } })
    return (await look()).message
  }
  writeFileSync(join(repo, 'empty.txt'), '')
  assert.equal(await messageOf('empty.txt', 'unstaged'), 'No changes, and no text to show.')

  writeFileSync(join(repo, 'staged.bin'), 'a\0')
  await git(repo, ['add', 'staged.bin'])
  assert.equal(await messageOf('staged.bin', 'staged'), 'Binary file: unstage it as a whole.')

  const blob = (await git(repo, ['hash-object', '-w', '--stdin'], { input: 'x\n' })).trim()
  await git(repo, ['update-index', '--index-info'], { input: [1, 2, 3].map((stage) => `100644 ${blob} ${stage}\tconflict.txt\n`).join('') })
  assert.equal(await messageOf('conflict.txt', 'unstaged'), 'Resolve the conflict in this file first.')
  await git(repo, ['rm', '-q', '--cached', 'conflict.txt'])

  await openTab({ target: null })
  assert.equal((await look()).message, 'Pick a file in the Line Stage panel.')
})

test('shows an error until the next change works', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const lock = join(repo, '.git/index.lock')
  writeFileSync(lock, '') // another git command is running
  await pressHeaderButton('whole-file')
  await waitFor(async () => (await look()).error.includes('index.lock'), 'the error')
  await new Promise((resolve) => setTimeout(resolve, 3000)) // longer than the tab waits between its looks
  assert.match((await look()).error, /index\.lock/)

  rmSync(lock)
  await pressHeaderButton('whole-file')
  await waitFor(async () => (await look()).error === '', 'the error to go')
  assert.equal(await indexText('a.js'), 'two\n')
})

test('does not stage lines of a file that has changed, and loads it again', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const { buttons } = await look()
  writeFileSync(join(repo, 'a.js'), 'zero\none\nthree\n')
  await browser.click(...middle(buttons[0]))
  await waitFor(async () => (await look()).error.includes('changed since'), 'the error')
  assert.equal(await indexText('a.js'), 'one\n')
  await waitFor(async () => (await look()).code.map((line) => line.text).join() === 'zero,one,three', 'the new text')
})

test('keeps quiet while the person is in another workspace', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const other = realpathSync(mkdtempSync(join(tmpdir(), 'line-stage-')))
  await git(other, ['init', '-q'])
  browser.focusWorkspace(other)
  await browser.run(() => window.orca.plugin.request('status', {})) // the worker has switched
  await new Promise((resolve) => setTimeout(resolve, 3000)) // longer than the tab waits between its looks
  const { error, message, buttons } = await look()
  assert.deepEqual([error, message, buttons.length], ['', null, 1])
  browser.focusWorkspace(repo)
  rmSync(other, { recursive: true })
})

// ---- Messages of the plugin

test('shows the file picked in the panel, but not one of another repository', options, async () => {
  writeFileSync(join(repo, 'other.js'), 'other\n')
  await openDiff('a.js', 'one\n', 'two\n')
  await browser.run((_editor, root) => window.orca.plugin.request('openDiff', { root, path: 'other.js', side: 'unstaged' }), repo)
  await waitFor(async () => (await header()).name === 'other.js (Working Tree)', 'the other file')
  await waitFor(async () => (await look()).code[0]?.text === 'other', 'its text')

  await browser.run(() => window.orcaMessages.target({ root: '/somewhere/else', path: 'a.js', side: 'unstaged' }))
  assert.equal((await header()).name, 'other.js (Working Tree)')
})

test('loads again at once when something was staged elsewhere', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await browser.run((_editor, root) => window.orca.plugin.request('stageFile', { root, path: 'a.js' }), repo)
  await waitFor(async () => (await look()).buttons.length === 0, 'the diff without changes', 1500)
})

// ---- Colours and font

test('uses the font and the theme of Orca', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const looks = () =>
    browser.run(({ newSide }) => {
      const line = newSide.getContainerDomNode().querySelector('.view-line')
      const editor = newSide.getContainerDomNode().querySelector('.monaco-editor-background')
      return { size: getComputedStyle(line).fontSize, height: line.offsetHeight, background: getComputedStyle(editor).backgroundColor }
    })
  assert.deepEqual(await looks(), { size: '14px', height: LINE, background: 'rgb(30, 30, 30)' })

  await browser.run((_editor, font) => {
    document.documentElement.classList.add('light')
    window.orcaListeners.theme()
    window.orcaListeners['editor.typography.changed'](font)
  }, { ...FONT, fontSize: 18, lineHeight: 30 })
  await settle()
  assert.deepEqual(await looks(), { size: '18px', height: 30, background: 'rgb(255, 255, 255)' })
})

test('marks the changed characters of a replaced line', options, async () => {
  const changed = lines(10)
  changed[6] = 'const other7 = 7'
  await openDiff('a.js', textOf(lines(10)), textOf(changed))
  const marks = await browser.run(({ newSide }) => {
    const top = newSide.getContainerDomNode().getBoundingClientRect().top
    return [...newSide.getContainerDomNode().querySelectorAll('.char-insert')]
      .map((mark) => mark.getBoundingClientRect())
      .map((mark) => ({ line: mark.top - top, width: mark.width }))
  })
  assert.equal(marks.length, 1)
  assert.ok(Math.abs(marks[0].line - 6 * LINE) < 3, 'in line 7')
  assert.ok(marks[0].width > 20 && marks[0].width < 60, 'only the changed word')
})

test('inline: removed lines have the colours of the language', options, async () => {
  await openDiff('a.js', "const text = 'old' // note\n", 'x\n', { inline: true })
  const colours = await browser.run(() => [...document.querySelectorAll('.view-lines.line-delete span')].map((span) => getComputedStyle(span).color))
  assert.ok(new Set(colours).size >= 4)
})

test('is only for reading, without a small map of the code', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await browser.run(({ newSide }) => newSide.focus())
  await browser.press('Delete', 'Delete', 46, 0)
  const { text, mapWidth } = await browser.run(({ newSide }) => ({ text: newSide.getValue(), mapWidth: newSide.getLayoutInfo().minimap.minimapWidth }))
  assert.deepEqual([text, mapWidth], ['two\n', 0])
})

// ---- More about buttons and selections

test('a button has its icon, stands in the middle of the line and moves with the text', options, async () => {
  const changed = lines(100)
  changed[9] = 'changed'
  await openDiff('a.js', textOf(lines(100)), textOf(changed))
  const place = () =>
    browser.run(({ newSide }) => {
      const button = document.querySelector('.stage-button')
      const start = newSide.getContainerDomNode().getBoundingClientRect().top
      return button && { icon: button.firstElementChild.className, top: button.getBoundingClientRect().top - start }
    })
  await browser.run(({ newSide }) => newSide.setScrollTop(0))
  await settle()
  const first = await place()
  assert.equal(first.icon, 'codicon codicon-add')
  assert.ok(Math.abs(first.top - (9 * LINE + (LINE - 16) / 2)) <= 1)

  await browser.run(({ newSide }) => newSide.setScrollTop(50))
  await settle()
  assert.ok(Math.abs((await place()).top - (first.top - 50)) <= 1)

  for (const scrollTop of [10 * LINE, 60 * LINE]) {
    await browser.run((editor, top) => editor.newSide.setScrollTop(top), scrollTop)
    await settle()
    assert.equal(await place(), null, 'no button for a change above the screen')
  }
})

test('there is no button for a change below the screen', options, async () => {
  const changed = lines(200)
  changed[0] = 'changed'
  changed[199] = 'changed'
  await openDiff('a.js', textOf(lines(200)), textOf(changed))
  await browser.run(({ newSide }) => newSide.setScrollTop(0))
  await settle()
  assert.equal((await look()).buttons.length, 1)
})

test('side by side: lines selected on the old side have their button there', options, async () => {
  await openDiff('a.js', 'a\nb\nc\nd\n', 'a\nd\n')
  await select(2, 2, 2, 'oldSide')
  const { buttons, newSideLeft } = await look()
  assert.deepEqual(buttons.map((button) => button.text), ['Stage Selected Lines'])
  assert.ok(buttons[0].left < newSideLeft)
  await browser.click(...middle(buttons[0]))
  await waitFor(async () => (await indexText('a.js')) === 'a\nc\nd\n', 'staging')
})

test('a selection without changes, or no selection, leaves the buttons alone', options, async () => {
  await openDiff('a.js', 'a\nb\nc\n', 'a\nb\nC\n')
  const titles = async () => (await look()).buttons.map((button) => button.text)
  await select(1, 1, 2)
  assert.deepEqual(await titles(), ['Stage This Change'])
  await select(3, 3, 2)
  assert.deepEqual(await titles(), ['Stage Selected Lines'])
  await select(3, 3, 1)
  assert.deepEqual(await titles(), ['Stage This Change'])
})

const redLines = () =>
  browser.run(() =>
    [...document.querySelectorAll('.view-lines.line-delete')]
      .map((line) => line.getBoundingClientRect().toJSON())
      .filter((line) => line.height > 0)
      .sort((a, b) => a.y - b.y),
  )
const selection = () =>
  browser.run(({ newSide }) => {
    const { startLineNumber, startColumn, endLineNumber, endColumn } = newSide.getSelection()
    return [startLineNumber, startColumn, endLineNumber, endColumn]
  })

test('inline: dragging from a removed line works in both directions and ends with the button', options, async () => {
  await openDiff('a.js', 'a\nb\nc\nd\n', 'a\nB\nc\nd\n', { inline: true })
  const [red] = await redLines()
  const from = { x: red.x + 30, y: red.y + LINE / 2 }

  await browser.drag(from, { x: from.x, y: from.y + 2 * LINE }) // to the line "c"
  assert.deepEqual(await selection(), [1, 2, 3, 2])

  // The mouse button is up, so moving on changes nothing.
  await browser.mouse('mouseMoved', from.x, from.y + 3 * LINE)
  assert.deepEqual(await selection(), [1, 2, 3, 2])

  await browser.drag(from, { x: red.x + 1, y: from.y - LINE }) // up to the line "a"
  assert.deepEqual(await selection(), [1, 1, 2, 2])

  // Outside of the editor there is nothing to select.
  await browser.drag(from, { x: from.x, y: 2 })
  assert.deepEqual(await selection(), [1, 2, 1, 2])

  // A click puts the cursor beside the removed line, and the keyboard works there.
  await browser.run(({ newSide }) => { newSide.setPosition({ lineNumber: 4, column: 1 }); document.activeElement.blur() })
  await browser.click(from.x, from.y)
  assert.deepEqual(await selection(), [1, 2, 1, 2])
  assert.equal(await browser.run(({ newSide }) => newSide.hasTextFocus()), true)
})

test('inline: only the left button on a removed line, or beside it, starts this selection', options, async () => {
  await openDiff('a.js', 'abc\nb\nc\nd\n', 'abc\nB\nc\nd\n', { inline: true })
  const [red] = await redLines()
  const onRed = { x: red.x + 30, y: red.y + LINE / 2 }
  const toC = { x: onRed.x, y: onRed.y + 2 * LINE }

  await browser.run(({ newSide }) => newSide.setPosition({ lineNumber: 4, column: 1 }))
  await browser.drag(onRed, toC, 'right')
  const [startLine, startColumn, endLine, endColumn] = await selection()
  assert.deepEqual([startLine, startColumn], [endLine, endColumn], 'the right button selects nothing')
  await browser.press('Escape', 'Escape', 27, 0) // closes the menu of the right button

  await browser.drag({ x: red.x - 40, y: onRed.y }, toC) // from the numbers
  assert.deepEqual(await selection(), [1, 4, 3, 2])

  // Text that is not removed is selected as usual, from the letter under the mouse.
  await browser.drag({ x: red.x + 1, y: toC.y }, { x: toC.x, y: toC.y + LINE })
  assert.deepEqual(await selection(), [3, 1, 4, 2])
})

test('inline: dragging from a line removed at the top of the file', options, async () => {
  await openDiff('a.js', 'gone\na\nb\n', 'a\nb\n', { inline: true })
  const [red] = await redLines()
  await browser.drag({ x: red.x + 30, y: red.y + LINE / 2 }, { x: red.x + 30, y: red.y + LINE * 1.5 })
  assert.deepEqual(await selection(), [1, 1, 1, 2])
  await settle()
  assert.deepEqual((await look()).buttons.map((button) => button.text), ['Stage Selected Lines'])
})

test('a renamed file shows its old name and can be staged without other changes', options, async () => {
  const text = textOf(lines(10))
  writeFileSync(join(repo, 'before.js'), text)
  await git(repo, ['add', 'before.js'])
  rmSync(join(repo, 'before.js'))
  writeFileSync(join(repo, 'after.js'), text + 'more\n')
  const target = { root: repo, path: 'after.js', side: 'unstaged', from: 'before.js' }
  const oldName = () => browser.run(() => document.getElementById('old-name').textContent)

  await openTab({ target })
  assert.equal(await oldName(), '← before.js')
  assert.equal((await look()).signs.length, 1)

  writeFileSync(join(repo, 'after.js'), text)
  await openTab({ target })
  const plain = await look()
  assert.deepEqual([plain.buttons, plain.headerButtons], [[], ['whole-file']])

  await pressHeaderButton('whole-file')
  await waitFor(async () => (await oldName()) === '', 'staging')
  const files = (await git(repo, ['ls-files'])).split('\n')
  assert.deepEqual([files.includes('before.js'), files.includes('after.js')], [false, true])
  await waitFor(async () => (await look()).headerButtons.length === 0, 'the button to go')
})

// ---- Pictures

/** What the preview shows: its sides as { title, pictures }, or null when it is hidden. */
const preview = () =>
  browser.run(async () => {
    const container = document.getElementById('preview')
    if (container.hidden) return null
    const read = async (figure) => {
      const image = figure.querySelector('img')
      await image?.decode().catch(() => {})
      await new Promise((resolve) => setTimeout(resolve, 50))
      return { width: image?.naturalWidth, caption: figure.querySelector('figcaption').textContent }
    }
    return Promise.all([...container.children].map(async (side) => ({
      title: side.querySelector('h2').textContent,
      pictures: await Promise.all([...side.querySelectorAll('figure')].map(read)),
    })))
  })

/** A real image file, made by Chrome. */
async function makeImage(type, width, height, colour = 'red') {
  const address = await browser.run((_editor, ...args) => {
    const canvas = document.createElement('canvas')
    canvas.width = args[1]
    canvas.height = args[2]
    const context = canvas.getContext('2d')
    context.fillStyle = args[3]
    context.fillRect(0, 0, args[1] / 2, args[2])
    return canvas.toDataURL(args[0])
  }, type, width, height, colour)
  return Buffer.from(address.split(',')[1], 'base64')
}

const svg = (width, inside = '') => `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="10">${inside}<rect width="5" height="5"/></svg>`

test('shows a PNG before and after the change, then alone when it is staged', options, async () => {
  await openDiff('any.js', 'a\n', 'b\n') // pictures are made in a page
  const [small, large] = [await makeImage('image/png', 40, 20), await makeImage('image/png', 60, 30)]
  await openDiff('logo.png', small, large)
  assert.deepEqual(await preview(), [
    { title: 'Before', pictures: [{ width: 40, caption: '40 × 20' }] },
    { title: 'After', pictures: [{ width: 60, caption: '60 × 30' }] },
  ])
  const { headerButtons, message, buttons } = await look()
  assert.deepEqual([headerButtons, message, buttons], [['whole-file'], null, []])

  await pressHeaderButton('whole-file')
  await waitFor(async () => (await preview()).length === 1, 'staging')
  assert.deepEqual(await preview(), [{ title: '', pictures: [{ width: 60, caption: '60 × 30' }] }])
  assert.deepEqual((await look()).headerButtons, [])
})

test('shows a new JPEG and a deleted one, and says when a file is broken', options, async () => {
  await openDiff('any.js', 'a\n', 'b\n')
  const jpeg = await makeImage('image/jpeg', 40, 20)
  writeFileSync(join(repo, 'photo.jpeg'), jpeg)
  await openTab({ target: { root: repo, path: 'photo.jpeg', side: 'unstaged' } })
  assert.deepEqual(await preview(), [{ title: 'Added', pictures: [{ width: 40, caption: '40 × 20' }] }])

  await git(repo, ['add', 'photo.jpeg'])
  rmSync(join(repo, 'photo.jpeg'))
  await openTab({ target: { root: repo, path: 'photo.jpeg', side: 'unstaged' } })
  assert.deepEqual((await preview()).map((side) => side.title), ['Deleted'])

  await openDiff('broken.png', jpeg, 'not an image\0')
  assert.deepEqual((await preview())[1].pictures, [{ caption: 'Cannot show this image.' }])
})

test('a renamed image can be staged without other changes', options, async () => {
  await openDiff('any.js', 'a\n', 'b\n')
  const png = await makeImage('image/png', 40, 20, 'blue')
  writeFileSync(join(repo, 'before.png'), png)
  await git(repo, ['add', 'before.png'])
  rmSync(join(repo, 'before.png'))
  writeFileSync(join(repo, 'renamed.png'), png)
  await openTab({ target: { root: repo, path: 'renamed.png', side: 'unstaged', from: 'before.png' } })
  assert.equal((await preview()).length, 1)
  assert.deepEqual((await look()).headerButtons, ['whole-file'])
})

test('an SVG file opens as code and has a preview', options, async () => {
  await openDiff('icon.svg', svg(30) + '\n', svg(50) + '\n')
  assert.equal(await preview(), null)
  const codeButtons = ['switch-preview', 'previous', 'next', 'switch-view', 'whole-file']
  const button = () => browser.run(() => [document.getElementById('switch-preview').title, document.querySelector('#switch-preview i').className])
  assert.deepEqual((await look()).headerButtons, codeButtons)
  assert.deepEqual(await button(), ['Show Preview', 'codicon codicon-open-preview'])

  await pressHeaderButton('switch-preview')
  assert.deepEqual(await preview(), [
    { title: 'Before', pictures: [{ width: 30, caption: '' }] },
    { title: 'After', pictures: [{ width: 50, caption: '' }] },
  ])
  assert.deepEqual((await look()).headerButtons, ['switch-preview', 'whole-file'])
  assert.deepEqual(await button(), ['Show Code', 'codicon codicon-code'])

  writeFileSync(join(repo, 'icon.svg'), svg(70) + '\n')
  await waitFor(async () => (await preview())[1].pictures[0].width === 70, 'the new picture')

  await pressHeaderButton('switch-preview')
  assert.equal(await preview(), null)
  assert.deepEqual((await look()).headerButtons, codeButtons)
})

test('finds all SVG images inside an XML file', options, async () => {
  const icons = (list) => `\n<?xml version="1.0" encoding="utf-8"?>\n<icons>\n${list.map((icon) => `<icon>${icon}</icon>\n`).join('')}</icons>\n`
  const withoutNamespace = svg(20).replace(/ xmlns="[^"]*"/, '')
  await openDiff('icons.xml', icons([svg(10)]), icons([svg(10), withoutNamespace, `<![CDATA[ ${svg(30)} ]]>`, 'text', '&lt;svg broken']))
  await pressHeaderButton('switch-preview')
  const widths = (await preview()).map((side) => side.pictures.map((picture) => picture.width))
  assert.deepEqual(widths, [[10], [10, 20, 30]])
})

test('an SVG cannot run scripts', options, async () => {
  const script = '<script>window.top.wasRun = true</script><image href="x" onerror="window.top.wasRun = true"/>'
  await openDiff('script.svg', svg(10), svg(20, script))
  await pressHeaderButton('switch-preview')
  assert.equal((await preview())[1].pictures[0].width, 20)
  await settle()
  assert.equal(await browser.run(() => window.wasRun === undefined), true)
})

test('there is no preview without SVG images, in broken XML and in other files', options, async () => {
  for (const [path, text] of [['plain.xml', '<a><b/></a>\n'], ['broken.xml', '<a><svg></a>\n'], ['page.js', svg(10) + '\n']]) {
    await openDiff(path, '\n', text)
    assert.equal((await look()).headerButtons.includes('switch-preview'), false, path)
  }
  await openDiff('half.svg', '<svg', svg(10))
  await pressHeaderButton('switch-preview')
  assert.deepEqual((await preview()).map((side) => side.title), ['Added'])
})

// ---- One tab, many files

/** Shows another file in the same tab, the way a click in the panel does. */
async function switchTo(path, { side = 'unstaged', from = null } = {}) {
  await sendTarget(path, { side, from })
  await waitFor(() => browser.run(() => document.getElementById('message').textContent !== 'Loading…'), 'the diff')
  await settle()
}

const sendTarget = (path, { side = 'unstaged', from = null } = {}) =>
  browser.run((_editor, target) => window.orcaMessages.target(target), { root: repo, path, side, from })

/** Writes a file that is staged with one text and has another on the disk. */
async function writeChanged(path, staged, onDisk) {
  writeFileSync(join(repo, path), staged)
  await git(repo, ['add', path])
  writeFileSync(join(repo, path), onDisk)
}

/** From now on the requests with this name wait for `release`, and are counted. */
const holdRequests = (heldName) =>
  browser.run((_editor, name) => {
    window.requestCount = 0
    const isReleased = new Promise((resolve) => { window.releaseRequests = resolve })
    const request = window.orca.plugin.request
    window.orca.plugin.request = async (...args) => {
      if (args[0] === name) {
        window.requestCount++
        await isReleased
      }
      return request(...args)
    }
  }, heldName)
const release = () => browser.run(() => window.releaseRequests())
const requestCount = () => browser.run(() => window.requestCount)

test('code, pictures and messages replace each other in one tab', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const png = await makeImage('image/png', 40, 20)
  await writeChanged('tab.svg', svg(10) + '\n', svg(20) + '\n')
  await writeChanged('tab.png', png, Buffer.concat([png, png]))
  await writeChanged('tab.bin', 'a\0b', 'a\0c')
  const state = async () => {
    const { buttons, message } = await look()
    return { buttons: buttons.length, message, hasPictures: (await preview()) !== null }
  }

  await switchTo('tab.svg')
  await pressHeaderButton('switch-preview')
  assert.deepEqual((await state()).hasPictures, true)
  await switchTo('a.js') // the preview was wanted, but there is none for this file
  assert.deepEqual(await state(), { buttons: 1, message: null, hasPictures: false })
  await switchTo('tab.png')
  assert.deepEqual(await state(), { buttons: 0, message: null, hasPictures: true })
  await switchTo('tab.bin')
  assert.deepEqual(await state(), { buttons: 0, message: 'Binary file: stage it as a whole.', hasPictures: false })
  await switchTo('a.js')
  assert.deepEqual(await state(), { buttons: 1, message: null, hasPictures: false })
})

test('files with the same changes are not mixed up, nor are the sides of a file', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await writeChanged('twin.js', 'one\n', 'two\n')
  await switchTo('twin.js')
  assert.deepEqual([(await header()).name, (await look()).buttons.length], ['twin.js (Working Tree)', 1])

  await switchTo('twin.js', { side: 'staged' })
  assert.equal((await header()).name, 'twin.js (Index)')
  const { buttons } = await look()
  assert.deepEqual(buttons.map((button) => button.text), ['Unstage This Change'])
  assert.equal(await browser.run(() => document.querySelector('.stage-button i').className), 'codicon codicon-remove')
})

test('a file that turns out to be renamed is compared with the old one', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const text = textOf(lines(10))
  await writeChanged('tab-old.js', text, text)
  rmSync(join(repo, 'tab-old.js'))
  writeFileSync(join(repo, 'tab-new.js'), text + 'more\n')
  await switchTo('tab-new.js')
  assert.equal((await look()).signs.length, 11)
  await switchTo('tab-new.js', { from: 'tab-old.js' })
  assert.equal((await look()).signs.length, 1)
  await switchTo('a.js')
  assert.equal(await browser.run(() => document.getElementById('old-name').textContent), '')
})

test('another file opens at its first change, the same one stays where it is', options, async () => {
  const changed = lines(400)
  changed[299] = 'changed'
  await openDiff('a.js', textOf(lines(400)), textOf(changed))
  await writeChanged('long-b.js', textOf(['b', ...lines(400)]), textOf(['b', ...changed]))
  const scrollTop = () => browser.run(({ newSide }) => newSide.getScrollTop())

  await browser.run(({ newSide }) => newSide.setScrollTop(0))
  await switchTo('long-b.js')
  assert.ok((await scrollTop()) > 200 * LINE)
  await browser.run(({ newSide }) => newSide.setScrollTop(1000))
  await switchTo('long-b.js')
  assert.equal(await scrollTop(), 1000)
})

test('while files load, the last picked one wins', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await writeChanged('first.js', 'x\n', 'first\n')
  await writeChanged('second.js', 'x\n', 'second\n')
  await holdRequests('diff')
  await sendTarget('first.js')
  assert.equal((await look()).message, 'Loading…')
  await sendTarget('second.js')
  assert.equal((await header()).name, 'second.js (Working Tree)')
  assert.equal(await requestCount(), 1, 'one request at a time')
  await release()
  await waitFor(async () => (await look()).code[0]?.text === 'second', 'the second file', 1500)
  assert.equal((await look()).message, null)
})

test('a button pressed twice works once', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await holdRequests('stageFile')
  await pressHeaderButton('whole-file')
  await pressHeaderButton('whole-file')
  assert.equal(await requestCount(), 1)
  assert.equal(await browser.run(() => document.body.classList.contains('busy')), true)
  await release()
  await waitFor(() => browser.run(() => !document.body.classList.contains('busy')), 'staging')
  assert.equal(await indexText('a.js'), 'two\n')
})

test('a selection survives the looks for changes', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  await select(1, 1, 3)
  await holdRequests('nothing')
  await new Promise((resolve) => setTimeout(resolve, 3000)) // longer than the tab waits between its looks
  assert.deepEqual(await selection(), [1, 1, 1, 3])
})

test('shows an error of loading until loading works', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  const failOnce = (code) =>
    browser.run((_editor, errorCode) => {
      const request = window.orca.plugin.request
      window.orca.plugin.request = async (...args) => {
        if (args[0] !== 'diff') return request(...args)
        window.orca.plugin.request = request
        throw Object.assign(new Error('Something went wrong'), { code: errorCode })
      }
      window.orcaMessages.changed({ root: 'elsewhere' }) // not about this tab
    }, code)
  await failOnce('other')
  await waitFor(async () => (await look()).error === 'Something went wrong', 'the error')
  await waitFor(async () => (await look()).error === '', 'the error to go')

  // The change worked, but the new diff did not come.
  await browser.run(() => {
    const request = window.orca.plugin.request
    window.orca.plugin.request = async (...args) => {
      if (args[0] === 'diff') throw new Error('Something went wrong')
      return request(...args)
    }
    window.repair = () => { window.orca.plugin.request = request }
  })
  await pressHeaderButton('whole-file')
  await waitFor(() => browser.run(() => !document.body.classList.contains('busy')), 'staging')
  assert.equal(await indexText('a.js'), 'two\n')
  assert.equal((await look()).error, 'Something went wrong')
  await browser.run(() => window.repair())
  await waitFor(async () => (await look()).error === '', 'the error to go')

  // The file changed between two parts of its diff: the tab starts over at once and says nothing.
  await writeChanged('again.js', 'x\n', 'again\n')
  await failOnce('stale_diff')
  await sendTarget('again.js')
  await waitFor(async () => (await look()).code[0]?.text === 'again', 'the second try', 1500)
  assert.equal((await look()).error, '')
})

test('works without the font and the saved view of Orca', options, async () => {
  await writeChanged('a.js', 'one\n', 'two\n')
  await openTab({ target: { root: repo, path: 'a.js', side: 'unstaged', from: null }, isSilent: true })
  const { buttons, headerButtons, error } = await look()
  assert.deepEqual([buttons.length, headerButtons.length, error], [1, 4, ''])
  assert.equal((await header()).switchView[0], 'Switch to Inline View')
})

test('a tab without a file waits for one', options, async () => {
  await openTab({ target: null })
  await browser.run((_editor, root) => {
    window.orcaMessages.changed({ root })
    window.orcaMessages.target({ root, path: 'a.js', side: 'unstaged', from: null })
  }, repo)
  await settle()
  const { message, error, headerButtons } = await look()
  assert.deepEqual([message, error, headerButtons], ['Pick a file in the Line Stage panel.', '', []])
})

// ---- Size and place

test('a narrow window keeps the view side by side, and the diff fits into it', options, async () => {
  await openDiff('a.js', 'one\n', 'two\n')
  try {
    await browser.resize(500, 400)
    await settle()
    const { width, oldNumbers } = await browser.run(({ diffEditor, oldSide }) => ({
      width: diffEditor.getContainerDomNode().firstElementChild.getBoundingClientRect().width,
      oldNumbers: oldSide.getContainerDomNode().querySelectorAll('.line-numbers').length,
    }))
    const { newSideLeft } = await look()
    assert.ok(width <= 500)
    assert.ok(oldNumbers > 0 && newSideLeft > 150 && newSideLeft < 350, 'two sides')
  } finally {
    await browser.resetSize()
  }
})

test('there is no empty space for buttons where they are not', options, async () => {
  const widths = () => browser.run(({ oldSide, newSide }) => [oldSide, newSide].map((side) => side.getLayoutInfo().glyphMarginWidth > 0))
  await openDiff('a.js', 'one\n', 'two\n')
  assert.deepEqual(await widths(), [true, true])
  await openDiff('a.js', 'one\n', 'two\n', { inline: true })
  assert.deepEqual(await widths(), [true, false])
  await openDiff('a.js', 'one\n', 'one\n')
  assert.deepEqual(await widths(), [false, false])
})

test('a long text ends at the bottom of the window', options, async () => {
  await openDiff('a.js', textOf(lines(100)), textOf(lines(101)))
  const gap = await browser.run(({ newSide }) => newSide.getScrollHeight() - newSide.getTopForLineNumber(newSide.getModel().getLineCount()))
  assert.ok(gap < 3 * LINE)
})

test('inline: numbers fit when only the old file is long', options, async () => {
  await openDiff('long.js', textOf(lines(12_000)), 'const value1 = 1\n', { inline: true })
  const { buttons } = await look()
  const minimum = await browser.run(({ oldSide }) => oldSide.getLayoutInfo().lineNumbersWidth)
  await openDiff('a.js', 'one\n', 'two\n', { inline: true })
  assert.equal(buttons.length, 1)
  assert.ok(minimum > (await browser.run(({ oldSide }) => oldSide.getLayoutInfo().lineNumbersWidth)))
})

test('a button stands at the end of its place and leaves the screen with its change', options, async () => {
  await openDiff('a.js', textOf(['first', ...lines(100)]), textOf(['first', ...lines(50).map((line) => line + ' // new'), ...lines(100)]))
  const place = () =>
    browser.run(({ newSide }) => {
      const { left, top } = newSide.getContainerDomNode().getBoundingClientRect()
      const { glyphMarginLeft, glyphMarginWidth } = newSide.getLayoutInfo()
      const button = document.querySelector('.stage-button').getBoundingClientRect()
      return { gap: left + glyphMarginLeft + glyphMarginWidth - button.right, top: button.top - top }
    })
  await browser.run(({ newSide }, top) => newSide.setScrollTop(top), 51 * LINE - 10) // 10 pixels of the last line
  await settle()
  const { gap, top } = await place()
  assert.ok(Math.abs(gap) < 1)
  assert.ok(Math.abs(top - (10 - LINE + (LINE - 16) / 2)) <= 1)
})

test('lines selected in several changes have one button, and none off the screen', options, async () => {
  const changed = lines(200)
  changed[1] = 'changed'
  changed[3] = 'changed'
  await openDiff('a.js', textOf(lines(200)), textOf(changed))
  await select(1, 5, 2)
  assert.deepEqual((await look()).buttons.map((button) => button.text), ['Stage Selected Lines'])
  await browser.run(({ newSide }) => newSide.setScrollTop(100 * 21))
  await settle()
  assert.deepEqual((await look()).buttons, [])
})

test('moving the cursor on one side keeps the selection of the other', options, async () => {
  await openDiff('a.js', 'a\nb\nc\nd\n', 'a\nd\n')
  await select(2, 2, 2, 'oldSide')
  await browser.run(({ newSide }) => newSide.setPosition({ lineNumber: 2, column: 1 }))
  await settle()
  assert.deepEqual((await look()).buttons.map((button) => button.text), ['Stage Selected Lines'])
})

test('marks changed spaces too', options, async () => {
  await openDiff('a.js', 'if (a) b()\n', '    if (a) b()\n')
  assert.equal(await browser.run(({ newSide }) => newSide.getContainerDomNode().querySelectorAll('.char-insert').length), 1)
})

test('a staged SVG has one picture, of a size that can be seen', options, async () => {
  await openDiff('icon.svg', '\n' + svg(10) + '\n', '\n' + svg(10) + '\n')
  await pressHeaderButton('switch-preview')
  assert.deepEqual((await preview()).map((side) => side.title), [''])
  const { width, text } = await browser.run(() => {
    const container = document.getElementById('preview')
    return { width: container.querySelector('img').getBoundingClientRect().width, text: container.textContent }
  })
  assert.deepEqual([width, text], [128, ''])
})

test('committed changes have a diff without buttons to stage', options, async () => {
  const commit = async (files) => {
    for (const [path, text] of Object.entries(files)) writeFileSync(join(repo, path), text)
    await git(repo, ['add', ...Object.keys(files)])
    await git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'change'])
  }
  await commit({ 'done.js': 'one\n', 'done.bin': 'a\0', 'done-old.js': textOf(lines(10)) })
  await git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  rmSync(join(repo, 'done-old.js'))
  await commit({ 'done.js': 'two\n', 'done.bin': 'b\0', 'done-old.js': '', 'done-new.js': textOf(lines(10)) })
  await git(repo, ['rm', '-q', '-f', 'done-old.js'])
  await git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-q', '-m', 'rename'])

  const side = 'committed'
  await openTab({ target: { root: repo, path: 'done.js', side, from: null } })
  assert.equal((await header()).name, 'done.js (Committed Local)')
  const { signs, buttons, headerButtons } = await look()
  assert.deepEqual([signs.length, buttons, headerButtons], [1, [], ['previous', 'next', 'switch-view']])
  await select(1, 1, 3)
  assert.deepEqual((await look()).buttons, [])

  await switchTo('done.bin', { side })
  assert.equal((await look()).message, 'Binary file.')
  await switchTo('done-new.js', { side, from: 'done-old.js' })
  assert.deepEqual([(await look()).headerButtons, await browser.run(() => document.getElementById('old-name').textContent)], [[], '← done-old.js'])
})

test('no page of these tests had an error', options, () => {
  assert.deepEqual(browser.errors, [])
})
