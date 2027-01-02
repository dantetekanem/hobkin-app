import assert from 'node:assert/strict'
import { existsSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { CANVAS_CLOSED } from '#shared/protocol/canvas.ts'
import { readCanvasRuntime } from '../src/canvas-runtime/inject.ts'
import { Canvases, canvasHandlers, type CanvasesOptions } from '../src/canvases.ts'
import { createClientTool } from '../src/client-tool.ts'
import { runCommand } from '../src/commands.ts'
import { listen } from '../src/server.ts'
import * as store from 'hobkin/src/cli/canvas.mjs'
import { afterTest, temporaryDirectory } from './support.ts'

const DURABLE = 'a1b2c3d4'

function setup(t: Parameters<typeof temporaryDirectory>[0], more: Partial<CanvasesOptions> = {}) {
  const root = temporaryDirectory(t)
  const downloads = join(temporaryDirectory(t), 'Downloads')
  mkdirSync(downloads)
  const changes: number[] = []
  const canvases = new Canvases({
    store,
    root: () => root,
    port: () => 4000,
    onChange: () => changes.push(Date.now()),
    downloads,
    home: root,
    ...more,
  })
  afterTest(t, () => canvases.stop())
  return { root, downloads, changes, canvases }
}

/** A host server in this process that serves only the canvases' drawings. */
async function serving(t: Parameters<typeof temporaryDirectory>[0], canvases: Canvases): Promise<string> {
  const server = await listen({
    port: 0,
    token: 'x',
    origins: [],
    dev: false,
    onConnection: () => {},
    serve: (request, response) => canvases.serve(request, response),
  })
  afterTest(t, () => server.close())
  return `http://127.0.0.1:${server.port}`
}

/** A drawing as the frame receives it: its bytes as sent, which keep a byte order mark that `text()` would drop. */
async function received(url: string) {
  const response = await fetch(url)
  const bytes = Buffer.from(await response.arrayBuffer())
  return { response, bytes, text: bytes.toString('utf8') }
}

/** The headers every drawing is sent with: its own sandbox, never cached, and readable by the drawing itself, which has no origin. */
function assertDrawingHeaders(response: Response, bytes: Buffer) {
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('content-type'), 'text/html; charset=utf-8')
  assert.equal(Number(response.headers.get('content-length')), bytes.length)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.equal(response.headers.get('x-content-type-options'), 'nosniff')
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer')
  assert.equal(response.headers.get('access-control-allow-origin'), '*')
  const policy = response.headers.get('content-security-policy') ?? ''
  assert.match(policy, /^sandbox /)
  assert.doesNotMatch(policy, /allow-same-origin/)
}

/**
 * Waits for something the folder watch reports. These tests check that a change arrives, not how fast: under the
 * whole suite's load the Mac can hold a watch event for seconds, so the wait is generous and a pass still returns at once.
 */
const WATCH_WAIT_MS = 15_000

async function until(check: () => boolean, what: string) {
  for (let waited = 0; waited < WATCH_WAIT_MS; waited += 25) {
    if (check()) return
    await new Promise((resolve) => setTimeout(resolve, 25))
  }
  assert.fail(`timed out waiting for ${what}`)
}

test('the window is told each canvas, and a change on disk reaches it', async (t) => {
  const { root, changes, canvases } = setup(t)
  assert.deepEqual(canvases.main, CANVAS_CLOSED)
  assert.deepEqual(canvases.others(), {})
  canvases.watch()

  // The shell command is another process writing the same files.
  store.showPage(root, 'main', { url: 'http://localhost:3000/app', title: 'App' })
  await until(() => changes.length === 1, 'the page to reach the window')
  assert.deepEqual(canvases.main, { open: true, url: 'http://localhost:3000/app', title: 'App', kind: 'page', revision: 1 })

  const entry = store.drawCanvas(root, DURABLE, { html: '<p>hi</p>', title: 'Sketch' })
  await until(() => changes.length === 2, 'the drawing to reach the window')
  assert.deepEqual(canvases.others(), { [DURABLE]: { open: true, url: `http://127.0.0.1:4000/canvas/${entry.key}?r=1`, title: 'Sketch', kind: 'drawing', revision: 1 } })
  assert.deepEqual(canvases.main.url, 'http://localhost:3000/app')

  // Nothing new on disk means nothing to tell.
  canvases.refresh()
  assert.equal(changes.length, 2)

  // A page that is not http or https never reaches the window, even when the file on disk names one: the store
  // refuses to write it, so this is a state file someone else changed.
  assert.throws(() => store.showPage(root, 'main', { url: 'file:///etc/passwd' }))
  const stateFile = join(root, 'canvas', 'state.json')
  const onDisk = JSON.parse(readFileSync(stateFile, 'utf8'))
  onDisk.canvases.main.url = 'file:///etc/passwd'
  writeFileSync(stateFile, JSON.stringify(onDisk))
  canvases.refresh()
  assert.deepEqual(canvases.main, CANVAS_CLOSED)

  store.closeCanvas(root, DURABLE)
  canvases.refresh()
  assert.deepEqual(canvases.others(), { [DURABLE]: CANVAS_CLOSED })
})

test("while the canvas folder is followed the host's timer reads nothing, and a change on disk still reaches the window", async (t) => {
  let reads = 0
  const { root, changes, canvases } = setup(t, { store: { ...store, readCanvases: (home: string) => (reads++, store.readCanvases(home)) } })
  canvases.watch()
  canvases.poll()
  reads = 0
  for (let tick = 0; tick < 5; tick++) canvases.poll()
  assert.equal(reads, 0)

  store.showPage(root, 'main', { url: 'http://localhost:3000/app', title: 'App' })
  await until(() => changes.length === 1, 'the page to reach the window')
  assert.equal(canvases.main.url, 'http://localhost:3000/app')
})

test("the host's timer reads the canvases of a home that opens later, moves, or closes", async (t) => {
  const first = temporaryDirectory(t)
  const second = temporaryDirectory(t)
  store.showPage(first, 'main', { url: 'http://localhost:3000/first' })
  store.showPage(second, 'main', { url: 'http://localhost:3000/second' })
  let open: string | null = null
  const { canvases } = setup(t, { root: () => open ?? assert.fail('Hobkin is not open') })
  canvases.watch()
  canvases.poll()
  assert.deepEqual(canvases.main, CANVAS_CLOSED)
  open = first
  canvases.poll()
  assert.equal(canvases.main.url, 'http://localhost:3000/first')
  open = second
  canvases.poll()
  assert.equal(canvases.main.url, 'http://localhost:3000/second')
  open = null
  canvases.poll()
  assert.deepEqual(canvases.main, CANVAS_CLOSED)
  open = second
  canvases.poll()
  assert.equal(canvases.main.url, 'http://localhost:3000/second', 'and again once it opens again')
})

test('a drawing is served only at its keyed address, sandboxed and uncached', async (t) => {
  const { root, canvases } = setup(t)
  const base = await serving(t, canvases)
  const html = '<!doctype html><title>t</title><p>drawn</p>'
  const entry = store.drawCanvas(root, 'main', { html, title: 'Drawn' })

  // The kit and the runtime are the files beside the host's code, put in right after the doctype.
  const { css, js } = readCanvasRuntime()
  const { response, bytes, text } = await received(`${base}/canvas/${entry.key}?r=1`)
  assertDrawingHeaders(response, bytes)
  assert.equal(text, `<!doctype html><style data-hb-runtime>${css}</style><script data-hb-runtime>${js}</script><title>t</title><p>drawn</p>`)

  for (const path of [`/canvas/${'0'.repeat(32)}`, `/canvas/${entry.key}/x`, '/canvas/../state.json', '/canvas/main', `/${entry.key}`, '/canvas/']) {
    assert.equal((await fetch(base + path)).status, 404, path)
  }
  assert.equal((await fetch(`${base}/canvas/${entry.key}`, { method: 'POST', body: 'x' })).status, 404)

  // A closed canvas no longer serves its drawing.
  store.closeCanvas(root, 'main')
  assert.equal((await fetch(`${base}/canvas/${entry.key}`)).status, 404)

  // A page is never served from here, at the key a drawing once had or at any other.
  store.showPage(root, 'main', { url: 'http://localhost:3000/' })
  assert.equal((await fetch(`${base}/canvas/${entry.key}`)).status, 404)
})

test('the kit and the runtime go in right after the doctype, or first when there is none', async (t) => {
  const runtime = { css: '.k{}', js: 'void 0' }
  const { root, canvases } = setup(t, { runtime: () => runtime })
  const base = await serving(t, canvases)
  const put = `<style data-hb-runtime>${runtime.css}</style><script data-hb-runtime>${runtime.js}</script>`

  // Each drawing as Hobkin wrote it, split where the two go in.
  const cases: [before: string, after: string][] = [
    ['<!doctype html>', '<title>t</title><p>café ✏️</p>'],
    ['<!DOCTYPE HTML PUBLIC "-//W3C//DTD HTML 4.01//EN">', '\n<html><body><p>upper case</p>'],
    ['﻿<!doctype html>', '<p>after a byte order mark</p>'],
    ['\n \t<!DocType html>', '\n<p>after white space</p>'],
    ['<!-- a note first --><!doctype html>', '<p>after a comment</p>'],
    ['', '<p>no doctype</p>'],
    ['', '<html><head><title>t</title></head><body><p>no doctype</p></body></html>'],
    // A byte order mark is not the drawing's content, so the two go after it.
    ['﻿', '<p>a byte order mark and no doctype</p>'],
    // A doctype that is not first is not the drawing's own.
    ['', '<p>late</p><!doctype html>'],
  ]
  for (const [before, after] of cases) {
    const entry = store.drawCanvas(root, 'main', { html: before + after })
    const { response, bytes, text } = await received(`${base}/canvas/${entry.key}?r=${entry.revision}`)
    assertDrawingHeaders(response, bytes)
    assert.equal(text, before + put + after, JSON.stringify(before + after))
  }
})

test('a drawing is served exactly as before when the runtime cannot be read', async (t) => {
  const { root, canvases } = setup(t, {
    runtime: () => {
      throw Error('The runtime is not there.')
    },
  })
  const base = await serving(t, canvases)
  const html = '﻿<!doctype html><title>t</title><p>café</p>'
  const entry = store.drawCanvas(root, 'main', { html })

  const { response, bytes, text } = await received(`${base}/canvas/${entry.key}?r=1`)
  assertDrawingHeaders(response, bytes)
  assert.equal(text, html)
  assert.deepEqual(bytes, readFileSync(store.drawingFile(root, 'main')))
})

test('Hobkin draws, reads, saves and closes through the client tool', async (t) => {
  const { root, downloads, changes, canvases } = setup(t)
  const tool = createClientTool({ run: (name, args) => runCommand(canvasHandlers(canvases), name, args) })
  const run = async (name: string, args: Record<string, unknown> = {}) => JSON.parse((await tool.execute('1', { action: 'run', name, args })).content[0]!.text)

  const listed = JSON.parse((await tool.execute('1', { action: 'list' })).content[0]!.text) as { name: string }[]
  for (const name of ['canvas.show', 'canvas.draw', 'canvas.read', 'canvas.save', 'canvas.close']) assert.ok(listed.some((command) => command.name === name), name)

  const drawn = await run('canvas.draw', { html: '<p>one</p>', title: 'My Plan' })
  assert.equal(drawn.open, true)
  assert.equal(drawn.kind, 'drawing')
  assert.equal(drawn.revision, 1)
  assert.equal(changes.length, 1)
  assert.equal((await run('canvas.draw', { html: '<p>two</p>', title: 'My Plan' })).revision, 2)

  const read = await run('canvas.read')
  assert.equal(read.state.kind, 'drawing')
  assert.equal(readFileSync(read.file, 'utf8'), '<p>two</p>')

  const saved = await run('canvas.save')
  assert.equal(saved.path, join(downloads, 'my-plan.html'))
  assert.equal(readFileSync(saved.path, 'utf8'), '<p>two</p>')
  // Saving never replaces a file: the next one in Downloads takes another name, and a path that is taken is refused.
  assert.equal((await run('canvas.save')).path, join(downloads, 'my-plan-2.html'))
  await assert.rejects(tool.execute('1', { action: 'run', name: 'canvas.save', args: { path: saved.path } }), /already exists/)

  // Another Hobkin's canvas is its own.
  await run('canvas.show', { url: 'http://localhost:3000/', hobkin: DURABLE })
  assert.equal(canvases.main.kind, 'drawing')
  assert.equal(canvases.others()[DURABLE]?.kind, 'page')

  const closed = await run('canvas.close')
  assert.deepEqual(closed, { open: false, url: null, title: null })
  assert.equal(existsSync(store.drawingFile(root, 'main')), true)
  await assert.rejects(tool.execute('1', { action: 'run', name: 'canvas.draw', args: { html: '<p/>', hobkin: 'zz' } }), Error)
})

test('the runtime retiring a session also revokes its local preview, without affecting another owner', async t => {
  const { root, canvases } = setup(t)
  const base = await serving(t, canvases)
  const session = 'session-preview'
  const file = join(root, 'index.html')
  writeFileSync(file, '<p>private preview</p>')
  const page = canvases.showHtml(session, '<p>test</p>')
  const other = canvases.showFile(DURABLE, file)
  const status = async (url: string) => (await fetch(base + new URL(url).pathname)).status
  assert.equal(await status(page.url!), 200)
  store.closeCanvas(root, session)
  canvases.refresh()
  assert.equal(await status(page.url!), 404)
  assert.equal(await status(other.url!), 200)
  store.closeCanvas(root, DURABLE)
  canvases.refresh()
  assert.equal(await status(other.url!), 404)
})

test('showHtml and promoteDrawing serve raw HTML as interactive browser pages at keyed URLs', async (t) => {
  const { canvases } = setup(t)
  const base = await serving(t, canvases)

  // Raw HTML fragment wraps cleanly and opens as kind="page" (real browser pane), not a drawing iframe.
  const page = canvases.showHtml('main', '<button>Play</button>', 'Tic-Tac-Toe')
  assert.equal(page.open, true)
  assert.equal(page.kind, 'page')
  assert.match(page.url ?? '', /\/canvas-page\/[0-9a-f]{32}$/)
  const pageUrl = `${base}${new URL(page.url!).pathname}`
  const res = await fetch(pageUrl)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('x-frame-options'), 'DENY')
  const html = await res.text()
  assert.match(html, /<!doctype html>/i)
  assert.match(html, /<button>Play<\/button>/)

  // Closing removes the keyed page immediately.
  canvases.close('main')
  assert.equal((await fetch(pageUrl)).status, 404)

  // Promoting a drawing canvas serves its exact HTML as an interactive browser page.
  canvases.draw(DURABLE, '<!doctype html><html><body><button>X</button></body></html>', 'Game')
  assert.equal(canvases.state(DURABLE).kind, 'drawing')
  const promoted = canvases.promoteDrawing(DURABLE)
  assert.equal(promoted?.open, true)
  assert.equal(promoted?.kind, 'page')
  const promotedRes = await fetch(`${base}${new URL(promoted!.url!).pathname}`)
  assert.equal(promotedRes.status, 200)
  assert.match(await promotedRes.text(), /<button>X<\/button>/)
})

test('canvases.serve rejects malformed or protocol-relative URLs with 400 and enforces loopback Host + tight egress CSP on drawings', async (t) => {
  const { root, canvases } = setup(t)
  const entry = store.drawCanvas(root, 'main', { html: '<!doctype html><p>safe</p>', title: 'Safe' })

  const callServe = (url: string | undefined, host?: string) => {
    let status = 0
    let headers: Record<string, unknown> = {}
    const req = { method: 'GET', url, headers: host ? { host } : {}, socket: { localPort: 4000 } } as unknown as IncomingMessage
    const res = {
      writeHead(code: number, hdrs: Record<string, unknown> = {}) {
        status = code
        headers = hdrs
        return this
      },
      end() {},
    } as unknown as ServerResponse
    const handled = canvases.serve(req, res)
    return { handled, status, headers }
  }

  for (const badUrl of ['//evil.example:80/canvas/' + entry.key, '//:80', '/\\evil.example/x', 'http://evil.example/canvas/' + entry.key]) {
    const out = callServe(badUrl, '127.0.0.1:4000')
    assert.equal(out.handled, true, badUrl)
    assert.equal(out.status, 400, badUrl)
  }

  // Non-loopback Host header on /canvas/<key> is rejected with 403.
  assert.equal(callServe(`/canvas/${entry.key}?r=1`, 'evil.example:4000').status, 403)
  assert.equal(callServe(`/canvas/${entry.key}?r=1`).status, 403)

  // Valid loopback Host gets tightened egress CSP allowing only this keyed drawing URL for revision fetches.
  const ok = callServe(`/canvas/${entry.key}?r=1`, '127.0.0.1:4000')
  assert.equal(ok.handled, true)
  assert.equal(ok.status, 200)
  const csp = String(ok.headers['content-security-policy'] ?? '')
  assert.match(csp, /^sandbox allow-scripts allow-forms allow-modals;/)
  assert.match(csp, /default-src 'none'/)
  assert.match(csp, /script-src 'unsafe-inline'/)
  assert.match(csp, /style-src 'unsafe-inline'/)
  assert.match(csp, /img-src data: blob:/)
  assert.match(csp, /font-src data:/)
  assert.match(csp, /media-src data: blob:/)
  assert.match(csp, new RegExp(`connect-src http://127\\.0\\.0\\.1:4000/canvas/${entry.key}(?:;|$)`))
  assert.match(csp, /form-action 'none'/)
  assert.doesNotMatch(csp, /allow-same-origin|allow-popups/)

  // Interactive page (/canvas-page/<key>) includes sandbox allow-scripts allow-forms and worker-src 'none'.
  const page = canvases.showHtml('main', '<button>Go</button>', 'Demo')
  const pageRes = callServe(new URL(page.url!).pathname, '127.0.0.1:4000')
  assert.equal(pageRes.status, 200)
  const pageCsp = String(pageRes.headers['content-security-policy'] ?? '')
  assert.match(pageCsp, /^sandbox allow-scripts allow-forms;/)
  assert.match(pageCsp, /worker-src 'none'/)
  assert.match(pageCsp, /connect-src 'none'/)
})

test('showFile blocks sensitive directories, secret files, ancestor segments, and symlinks, and disables siblings in broad dirs', (t) => {
  const homeDir = temporaryDirectory(t)
  const downloads = join(homeDir, 'Downloads')
  const desktop = join(homeDir, 'Desktop')
  const documents = join(homeDir, 'Documents')
  mkdirSync(downloads, { recursive: true })
  mkdirSync(desktop, { recursive: true })
  mkdirSync(documents, { recursive: true })
  const { canvases } = setup(t, { home: homeDir, downloads })

  const write = (rel: string, content = 'secret') => {
    const file = join(homeDir, rel)
    mkdirSync(join(file, '..'), { recursive: true })
    writeFileSync(file, content)
    return file
  }

  const blockedFiles = [
    write('.hobkin/config.json'),
    write('.ssh/id_rsa'),
    write('.ssh/nested/notes.txt'),
    write('.gnupg/secring.gpg'),
    write('.aws/credentials'),
    write('.kube/config'),
    write('Library/Keychains/login.keychain-db'),
    write('project/.env'),
    write('project/.env.production'),
    write('project/server.key'),
    write('project/cert.pem'),
    write('project/host.json'),
    write('project/voice.json'),
    write('project/remote.json'),
    write('project/auth.json'),
    write('project/gcp-credentials.json'),
    write('project/remote-auth.sqlite'),
    write('project/my-credentials-backup/readme.txt'),
  ]
  for (const file of blockedFiles) {
    assert.throws(() => canvases.showFile('main', file), /cannot be opened in Canvas/, file)
  }

  // Symlink pointing to a sensitive file is blocked after realpath resolution.
  const safeDir = join(homeDir, 'safe-project')
  mkdirSync(safeDir, { recursive: true })
  const symlinkToSecret = join(safeDir, 'innocent.txt')
  symlinkSync(join(homeDir, 'project', '.env'), symlinkToSecret)
  assert.throws(() => canvases.showFile('main', symlinkToSecret), /cannot be opened in Canvas/)

  // Sensitive files inside an opened project folder are excluded from listings and refused on direct fetch.
  writeFileSync(join(safeDir, 'public.txt'), 'ok')
  writeFileSync(join(safeDir, 'private.key'), 'PRIVATE')
  writeFileSync(join(safeDir, 'host.json'), '{"token":"secret"}')
  const serveGet = (url: string) => {
    let status = 0
    let headers: Record<string, unknown> = {}
    let body: Buffer = Buffer.alloc(0)
    const req = { method: 'GET', url, headers: { host: '127.0.0.1:4000' }, socket: { localPort: 4000 } } as unknown as IncomingMessage
    const res = {
      writeHead(code: number, hdrs: Record<string, unknown> = {}) { status = code; headers = hdrs; return this },
      end(chunk?: Buffer | string) { body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? '') },
    } as unknown as ServerResponse
    const handled = canvases.serve(req, res)
    return { handled, status, headers, body: body.toString('utf8') }
  }
  const dirState = canvases.showFile('main', safeDir)
  const dirKey = new URL(dirState.url!).pathname.split('/')[2]!
  const listing = serveGet(`/canvas-file/${dirKey}/`)
  assert.equal(listing.status, 200)
  assert.match(listing.body, /public\.txt/)
  assert.doesNotMatch(listing.body, /private\.key|host\.json|innocent\.txt/)
  assert.equal(serveGet(`/canvas-file/${dirKey}/private.key`).handled, false)
  assert.equal(serveGet(`/canvas-file/${dirKey}/host.json`).handled, false)
  assert.equal(serveGet(`/canvas-file/${dirKey}/public.txt`).status, 200)

  // Broad directories (Desktop, Documents, Downloads, $HOME, /tmp) disable allowSiblings and apply sandboxed single-file CSP.
  for (const dir of [homeDir, downloads, desktop, documents]) {
    const htmlFile = join(dir, 'page.html')
    const siblingFile = join(dir, 'sibling.txt')
    writeFileSync(htmlFile, '<!doctype html><p>solo</p>')
    writeFileSync(siblingFile, 'neighbor-secret')
    const state = canvases.showFile('main', htmlFile)
    const key = new URL(state.url!).pathname.split('/')[2]!
    const htmlRes = serveGet(`/canvas-file/${key}/page.html`)
    assert.equal(htmlRes.status, 200, dir)
    const csp = String(htmlRes.headers['content-security-policy'] ?? '')
    assert.match(csp, /^sandbox allow-scripts allow-forms;/, dir)
    assert.match(csp, /worker-src 'none'/, dir)
    assert.match(csp, /connect-src 'none'/, dir)
    assert.equal(serveGet(`/canvas-file/${key}/sibling.txt`).handled, false, `sibling blocked in ${dir}`)
  }

  // Dedicated project subfolder keeps allowSiblings with worker-src 'none' and connect-src 'self'.
  const multiHtml = join(safeDir, 'index.html')
  writeFileSync(multiHtml, '<!doctype html><p>multi</p>')
  const multiState = canvases.showFile('main', multiHtml)
  const multiKey = new URL(multiState.url!).pathname.split('/')[2]!
  const multiRes = serveGet(`/canvas-file/${multiKey}/index.html`)
  assert.equal(multiRes.status, 200)
  const multiCsp = String(multiRes.headers['content-security-policy'] ?? '')
  assert.match(multiCsp, /worker-src 'none'/)
  assert.match(multiCsp, /connect-src 'self'/)
  assert.doesNotMatch(multiCsp, /^sandbox /)
  assert.equal(serveGet(`/canvas-file/${multiKey}/public.txt`).status, 200)

  // Opening a broad directory itself (e.g. Downloads) still forces sandboxed single-file CSP on nested HTML.
  const broadDirState = canvases.showFile('main', downloads)
  const broadDirKey = new URL(broadDirState.url!).pathname.split('/')[2]!
  const nestedHtmlRes = serveGet(`/canvas-file/${broadDirKey}/page.html`)
  assert.equal(nestedHtmlRes.status, 200)
  const nestedCsp = String(nestedHtmlRes.headers['content-security-policy'] ?? '')
  assert.match(nestedCsp, /^sandbox allow-scripts allow-forms;/)
  assert.match(nestedCsp, /connect-src 'none'/)

  // Post-open symlink swap of a single served file to a sensitive file is blocked at serve time.
  const swapFile = join(safeDir, 'swap.txt')
  writeFileSync(swapFile, 'harmless')
  const swapState = canvases.showFile('main', swapFile)
  const swapKey = new URL(swapState.url!).pathname.split('/')[2]!
  assert.equal(serveGet(`/canvas-file/${swapKey}/swap.txt`).status, 200)
  rmSync(swapFile)
  symlinkSync(join(safeDir, 'private.key'), swapFile)
  assert.equal(serveGet(`/canvas-file/${swapKey}/swap.txt`).handled, false)
  void tmpdir
})
