import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { changesInLines, readDiff } from '../editor/changes.mjs'
import { languageOf } from '../editor/languages.mjs'

// a b are replaced with A B x, d is removed, f is added
const example = readDiff(['-a', '-b', '+A', '+B', '+x', ' c', '-d', ' e', '+f'])

test('splits a diff into two texts and blocks of changes', () => {
  assert.equal(example.oldText, 'a\nb\nc\nd\ne\n')
  assert.equal(example.newText, 'A\nB\nx\nc\ne\nf\n')
  assert.deepEqual(example.blocks, [
    { oldStart: 1, newStart: 1, oldIds: [0, 1], newIds: [2, 3, 4] },
    { oldStart: 4, newStart: 5, oldIds: [6], newIds: [] },
    { oldStart: 6, newStart: 6, oldIds: [], newIds: [8] },
  ])
})

test('leaves out the last newline only where the file has none', () => {
  const mark = '\\ No newline at end of file'
  const texts = (lines) => {
    const { oldText, newText } = readDiff(lines)
    return [oldText, newText]
  }
  assert.deepEqual(texts(['-a', mark, '+a', '+b']), ['a', 'a\nb\n'])
  assert.deepEqual(texts(['-a', '+a', mark]), ['a\n', 'a'])
  assert.deepEqual(texts([' last', mark]), ['last', 'last'])
})

test('a selected line takes the line it replaces along', () => {
  const { blocks } = example
  assert.deepEqual(changesInLines(blocks, 'new', 1, 1), [2, 0])
  assert.deepEqual(changesInLines(blocks, 'new', 3, 3), [4])
  assert.deepEqual(changesInLines(blocks, 'old', 2, 2), [1, 3, 4])
  assert.deepEqual(changesInLines(blocks, 'new', 4, 4), [])
})

test('a removed line is selected on its own side, or with both lines around it', () => {
  const { blocks } = example
  assert.deepEqual(changesInLines(blocks, 'old', 4, 4), [6])
  assert.deepEqual(changesInLines(blocks, 'new', 4, 5), [6])
  assert.equal(changesInLines(blocks, 'new', 1, 6).length, 7)
})

test('a line removed at the top of the file goes with the first line', () => {
  const { blocks } = readDiff(['-gone', ' a', ' b'])
  assert.deepEqual(changesInLines(blocks, 'new', 1, 1), [0])
  assert.deepEqual(changesInLines(blocks, 'new', 2, 2), [])
})

test('a selection below a block does not take it', () => {
  const { blocks } = readDiff(['-a', '-b', '-c', '+A', ' d', ' e'])
  assert.deepEqual(changesInLines(blocks, 'new', 2, 3), [])
})

test('shows a carriage return inside a line as a sign', () => {
  assert.equal(readDiff(['+one\rtwo']).newText, 'one␍two\n')
})

test('finds the language of a file', () => {
  assert.equal(languageOf('src/Api/Startup.cs'), 'csharp')
  assert.equal(languageOf('deploy/Dockerfile'), 'docker')
  assert.equal(languageOf('tsconfig.json'), 'jsonc')
  assert.equal(languageOf('LICENSE'), 'plaintext')
})

test('languages.mjs and build/highlighting.js list the same languages', () => {
  const read = (path) => readFileSync(new URL(path, import.meta.url), 'utf8')
  const inEditor = [...read('../editor/languages.mjs').matchAll(/^ {2}(\w+): \[/gm)].map((match) => match[1])
  const inBuild = [...read('../build/highlighting.js').matchAll(/^import (\w+) from/gm)].map((match) => match[1])
  assert.deepEqual(inEditor, inBuild)
})
