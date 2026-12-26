// Runs the diff tab and the panel in a real Chrome for editor.test.mjs and panel.test.mjs: the pages and the worker are the real ones,
// only Orca is a stand-in. Chrome is driven through its DevTools protocol, so nothing has to be installed.
import { spawn, spawnSync } from 'node:child_process'
import { createReadStream, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { extname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import activate from '../src/worker.mjs'
import { checkMessage } from './orca-messages.mjs'

const PLUGIN = fileURLToPath(new URL('..', import.meta.url))
const CONTENT_TYPES = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.ttf': 'font/ttf' }
const CONTENT_POLICY = "default-src 'self'; script-src 'self' 'unsafe-inline'; style-src 'self' 'unsafe-inline'; font-src 'self' data:; img-src 'self' data: blob:"

const CHROME_NAMES = [
  process.env.CHROME,
  'google-chrome-stable',
  'google-chrome',
  'chromium',
  'chromium-browser',
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
]

/** Path of Chrome, or undefined when there is none. The variable CHROME can name another one. */
export function findChrome() {
  return CHROME_NAMES.find((name) => name && spawnSync(name, ['--version']).status === 0)
}

export async function waitFor(check, what, timeoutMs = 10_000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    const result = await check()
    if (result) return result
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  throw new Error(`Waited too long for ${what}`)
}

// ---- The plugin without Orca

/** Runs in the page before its own scripts and gives it the `orca` object. */
function orcaInPage({ target, isInlineSaved, font, isSilent }) {
  const listeners = {}
  window.orcaListeners = {} // a test calls these to play an event of Orca
  window.orcaMessages = listeners // and these for a message of the worker
  const request = async (name, input) => {
    checkMessage(input)
    const response = await fetch('/request', { method: 'POST', body: JSON.stringify({ name, input }) })
    const { result, error, posts } = await response.json()
    for (const [event, message] of posts) listeners[event]?.(message)
    if (error) throw Object.assign(new Error(error.message), error)
    return result
  }
  const saved = { inline: isInlineSaved }
  const answer = async (value) => {
    if (isSilent) throw new Error('Orca does not answer')
    return value
  }
  window.orca = {
    on: (event, listener) => { window.orcaListeners[event] = listener },
    host: { call: (name) => answer({ 'editor.readTypography': font }[name]) },
    storage: { get: (name) => answer(saved[name]), set: async (name, value) => { saved[name] = value } },
    plugin: { request, on: (event, listener) => { listeners[event] = listener } },
    document: { onDidChange: (listener) => listener({ content: { text: JSON.stringify(target) } }) },
  }
}

/** For build/mutation.sh: Stryker names the broken place in the environment, and a page has none. */
function mutantInPage() {
  const mutant = process.env.__STRYKER_ACTIVE_MUTANT__
  return mutant ? `window.process = { env: { __STRYKER_ACTIVE_MUTANT__: '${mutant}' } };` : ''
}

function servePlugin(repo) {
  const handlers = {}
  let posts = []
  let focused = repo // path of the workspace the person is in, it is its id too
  const answers = {
    'workspace.readContext': () => ({ workspaceId: focused }),
    'workspace.list': () => ({ workspaces: [{ id: focused, name: 'test', path: focused, hostId: 'local' }] }),
    'editor.open': () => ({}),
  }
  activate({
    panels: {
      handle: (name, handler) => { handlers[name] = handler },
      post: (event, message) => {
        checkMessage(message)
        posts.push([event, message])
      },
    },
    host: { call: async (name) => answers[name]() },
  })

  async function answerRequest(request, response) {
    let body = ''
    for await (const chunk of request) body += chunk
    const { name, input } = JSON.parse(body)
    posts = []
    const answer = {}
    try {
      answer.result = await handlers[name](input)
      checkMessage(answer.result)
    } catch (error) {
      answer.error = { message: error.message, code: error.code }
    }
    response.end(JSON.stringify({ ...answer, posts }))
  }

  const server = createServer((request, response) => {
    if (request.url === '/request') return answerRequest(request, response)

    const { pathname, searchParams } = new URL(request.url, 'http://localhost')
    const file = join(PLUGIN, pathname)
    if (!existsSync(file)) return response.writeHead(404).end()

    response.setHeader('Content-Type', CONTENT_TYPES[extname(file)])
    response.setHeader('Content-Security-Policy', CONTENT_POLICY)
    if (extname(file) !== '.html') return createReadStream(file).pipe(response)

    const script = `<script>${mutantInPage()}${checkMessage}\n(${orcaInPage})(${searchParams.get('settings')})</script>`
    response.end(readFileSync(file, 'utf8').replace('<head>', '<head>' + script))
  })
  return { server, focusWorkspace: (path) => { focused = path } }
}

// ---- Chrome

/** Starts Chrome with the plugin for one repository. */
export async function openBrowser(chromePath, repo) {
  const { server, focusWorkspace } = servePlugin(repo)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const origin = `http://127.0.0.1:${server.address().port}`

  const profile = mkdtempSync(join(tmpdir(), 'line-stage-chrome-'))
  const options = ['--headless=new', '--no-first-run', '--remote-debugging-port=0', '--window-size=1000,600']
  const chrome = spawn(chromePath, [...options, `--user-data-dir=${profile}`, 'about:blank'], { stdio: 'ignore' })

  const portFile = join(profile, 'DevToolsActivePort')
  const port = await waitFor(() => existsSync(portFile) && readFileSync(portFile, 'utf8').split('\n')[0], 'Chrome')
  const pages = await waitFor(async () => {
    const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json()
    return list.filter((page) => page.type === 'page')
  }, 'a page')

  const errors = [] // what went wrong in the page
  const send = await connect(pages[0].webSocketDebuggerUrl, errors)
  await send('Runtime.enable')

  /** Runs a function in the page. It gets the module editor/diff-editor.mjs, null in the panel, and `args`. */
  async function run(callback, ...args) {
    const editorModule = `(location.pathname.startsWith('/panel/') ? Promise.resolve(null) : import('/editor/diff-editor.mjs'))`
    const expression = `${editorModule}.then((editor) => (${callback})(editor, ...${JSON.stringify(args)}))`
    const { result, exceptionDetails } = await send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true })
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description ?? exceptionDetails.text)
    return result.value
  }

  const mouse = (type, x, y, button = 'left') => {
    const pressed = button === 'left' ? 1 : 2
    return send('Input.dispatchMouseEvent', { type, x, y, button, buttons: type === 'mouseReleased' ? 0 : pressed, clickCount: 1 })
  }

  return {
    errors,
    run,
    focusWorkspace,
    mouse,
    /** Opens the diff tab. `settings` are { target, isInlineSaved, font, isSilent }. */
    open: (settings) => send('Page.navigate', { url: `${origin}/editor/index.html?settings=${encodeURIComponent(JSON.stringify(settings))}` }),
    openPanel: () => send('Page.navigate', { url: `${origin}/panel/index.html?settings={}` }),
    resize: (width, height) => send('Emulation.setDeviceMetricsOverride', { width, height, deviceScaleFactor: 1, mobile: false }),
    resetSize: () => send('Emulation.clearDeviceMetricsOverride'),
    async drag(from, to, button) {
      await mouse('mousePressed', from.x, from.y, button)
      await mouse('mouseMoved', (from.x + to.x) / 2, (from.y + to.y) / 2, button)
      await mouse('mouseMoved', to.x, to.y, button)
      await mouse('mouseReleased', to.x, to.y, button)
    },
    async click(x, y) {
      await mouse('mousePressed', x, y)
      await mouse('mouseReleased', x, y)
    },
    async press(key, code, keyCode, modifiers) {
      const event = { key, code, windowsVirtualKeyCode: keyCode, modifiers }
      await send('Input.dispatchKeyEvent', { type: 'keyDown', ...event })
      await send('Input.dispatchKeyEvent', { type: 'keyUp', ...event })
    },
    async close() {
      const closed = new Promise((resolve) => chrome.once('exit', resolve))
      chrome.kill()
      await closed
      server.closeAllConnections()
      server.close()
      rmSync(profile, { recursive: true, force: true, maxRetries: 5 })
    },
  }
}

async function connect(url, errors) {
  const socket = new WebSocket(url)
  await new Promise((resolve) => { socket.onopen = resolve })

  const waiting = new Map()
  let lastId = 0
  socket.onmessage = ({ data }) => {
    const { id, result, method, params } = JSON.parse(data)
    if (id) waiting.get(id)?.(result)
    if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description ?? params.exceptionDetails.text)
  }
  return (method, params = {}) =>
    new Promise((resolve) => {
      waiting.set(++lastId, resolve)
      socket.send(JSON.stringify({ id: lastId, method, params }))
    })
}
