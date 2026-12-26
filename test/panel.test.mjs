// The panel in a real Chrome. Without Chrome these tests are skipped.
import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { git } from '../src/git.mjs'
import { findChrome, openBrowser, waitFor } from './browser.mjs'

const chrome = findChrome()
const options = { skip: chrome ? false : 'Chrome is not installed' }
const TEXT = 'one\ntwo\nthree\nfour\nfive\n'

let repo
let browser

// A repository with a changed file, a renamed one and one that moved to another folder.
beforeEach(async () => {
  if (!chrome) return
  repo = realpathSync(mkdtempSync(join(tmpdir(), 'line-stage-')))
  mkdirSync(join(repo, 'src'))
  await git(repo, ['init', '-q', '-b', 'main'])
  for (const path of ['a.txt', 'src/old.txt', 'top.txt']) writeFileSync(join(repo, path), path + '\n' + TEXT)
  await git(repo, ['add', '.'])
  await git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'first'])
  writeFileSync(join(repo, 'a.txt'), 'changed\n' + TEXT)
  renameSync(join(repo, 'src/old.txt'), join(repo, 'src/new.txt'))
  renameSync(join(repo, 'top.txt'), join(repo, 'src/top.txt'))
  browser = await openBrowser(chrome, repo)
  await browser.openPanel()
  await waitForRows((rows) => rows.length > 1)
})
afterEach(async () => {
  if (!chrome) return
  await browser.close()
  rmSync(repo, { recursive: true })
})

const readRows = () => browser.run(() => [...document.querySelectorAll('.row')].map((row) => row.innerText.replace(/\s+/g, ' ').trim()))
const errorText = () => browser.run(() => document.getElementById('error').textContent)

async function waitForRows(check) {
  return waitFor(async () => {
    const rows = await readRows().catch(() => [])
    return check(rows) && rows
  }, 'the list of files')
}

/** Clicks the row whose text has `name`, or the button in it. */
function clickRow(name, what = 'row') {
  return browser.run((_editor, text, target) => {
    const row = [...document.querySelectorAll('.row')].find((item) => item.innerText.includes(text))
    ;(target === 'button' ? row.querySelector('button') : row).click()
  }, name, what)
}

const stagedNames = async () => (await git(repo, ['diff', '--cached', '--name-status'])).trim().split('\n').filter(Boolean)

test('shows a renamed file as one row with its old name', options, async () => {
  const rows = await readRows()
  const row = (name) => rows.find((text) => text.includes(name))
  assert.match(row('new.txt'), /^new\.txt ← old\.txt .*R$/)
  assert.match(row('← top.txt'), /^top\.txt ← top\.txt .*R$/)
  assert.match(row('a.txt'), /M$/)
})

test('opens, stages and unstages a file that was not renamed', options, async () => {
  await clickRow('a.txt')
  const tabFile = join(repo, '.line-stage', 'Diff.linestage')
  const target = await waitFor(() => { try { return JSON.parse(readFileSync(tabFile, 'utf8')) } catch { return null } }, 'the diff tab')
  assert.deepEqual(target, { root: repo, path: 'a.txt', side: 'unstaged', from: null })

  await clickRow('a.txt', 'button')
  await waitFor(async () => (await stagedNames()).length === 1, 'staging')
  assert.deepEqual(await stagedNames(), ['M\ta.txt'])
  await waitForRows((rows) => rows.some((text) => /^staged/i.test(text)))
  await browser.run(() => [...document.querySelectorAll('.section')].at(-1).click())
  await waitForRows((rows) => rows.at(-1).startsWith('a.txt'))
  await clickRow('a.txt', 'button')
  await waitFor(async () => (await stagedNames()).length === 0, 'unstaging')
  assert.equal(await errorText(), '')
})

test('stages and unstages a renamed file and a folder', options, async () => {
  await clickRow('new.txt', 'button')
  await waitFor(async () => (await stagedNames()).length === 1, 'staging')
  assert.match((await stagedNames())[0], /^R\d+\tsrc\/old\.txt\tsrc\/new\.txt$/)
  await waitForRows((rows) => rows.some((text) => /^staged/i.test(text)))

  await clickRow('src', 'button')
  await waitFor(async () => (await stagedNames()).length === 2, 'staging the folder')
  await waitForRows((rows) => !rows.some((text) => text.startsWith('src')))
  await browser.run(() => [...document.querySelectorAll('.section')].at(-1).querySelector('button').click())
  await waitFor(async () => (await stagedNames()).length === 0, 'unstaging everything')
  assert.equal(await errorText(), '')
  assert.deepEqual(browser.errors, [])
})

test('committed changes are folded below the staged ones and are only to look at', options, async () => {
  const commit = (text) => git(repo, ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qam', text])
  await git(repo, ['update-ref', 'refs/remotes/origin/main', 'HEAD'])
  await git(repo, ['switch', '-q', '-c', 'work'])
  await commit('pushed')
  await git(repo, ['update-ref', 'refs/remotes/origin/work', 'HEAD'])
  writeFileSync(join(repo, 'a.txt'), 'local\n' + TEXT)
  await commit('local')
  writeFileSync(join(repo, 'a.txt'), 'staged\n' + TEXT)
  await git(repo, ['add', 'a.txt'])

  const titles = () => browser.run(() => [...document.querySelectorAll('.section .name')].map((name) => name.textContent))
  await waitFor(async () => (await titles()).length === 3, 'the sections')
  assert.deepEqual(await titles(), ['Changes', 'Staged', 'Committed Local'])
  const open = await browser.run(() => [...document.querySelectorAll('.section')].map((row) => !row.classList.contains('folded')))
  assert.deepEqual(open, [true, false, false])

  await clickRow('COMMITTED LOCAL') // unfolds it
  const rows = await waitForRows((list) => list.some((text) => text.startsWith('a.txt')))
  assert.match(rows.find((text) => text.startsWith('a.txt')), /\+1 −1 M$/)
  const buttons = await browser.run(() => [...document.querySelectorAll('.row')].filter((row) => row.querySelector('button')).map((row) => row.innerText.split('\n')[0]))
  assert.equal(buttons.some((text) => /Committed|a\.txt/i.test(text)), false)

  await clickRow('a.txt')
  const tabFile = join(repo, '.line-stage', 'Diff.linestage')
  const target = await waitFor(() => { try { return JSON.parse(readFileSync(tabFile, 'utf8')) } catch { return null } }, 'the diff tab')
  assert.deepEqual(target, { root: repo, path: 'a.txt', side: 'committed', from: null })
  assert.equal(await errorText(), '')
})
