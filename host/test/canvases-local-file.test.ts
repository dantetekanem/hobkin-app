import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as canvasStore from 'hobkin/src/cli/canvas.mjs'
import { Canvases } from '../src/canvases.ts'

function serveResponse(canvases: Canvases, url: string, host = '127.0.0.1:45678') {
  let status = 0
  let headers: Record<string, unknown> = {}
  let body: Buffer = Buffer.alloc(0)
  const req = { method: 'GET', url, headers: host ? { host } : {} } as IncomingMessage
  const res = {
    writeHead(code: number, hdrs: Record<string, unknown>) {
      status = code
      headers = hdrs
      return this
    },
    end(chunk?: Buffer | string) {
      body = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk ?? '')
    },
  } as unknown as ServerResponse
  const handled = canvases.serve(req, res)
  return { handled, status, headers, body }
}

test('Canvases.showFile serves local files, HTML sibling assets, and directories while blocking traversal', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-local-file-root-'))
  const work = mkdtempSync(join(tmpdir(), 'hobkin-local-file-work-'))
  const outside = mkdtempSync(join(tmpdir(), 'hobkin-local-file-outside-'))
  t.after(() => {
    rmSync(root, { recursive: true, force: true })
    rmSync(work, { recursive: true, force: true })
    rmSync(outside, { recursive: true, force: true })
  })

  const secretPath = join(outside, 'secret.txt')
  writeFileSync(secretPath, 'top-secret')
  const project = join(work, 'site')
  mkdirSync(project, { recursive: true })
  const pdfPath = join(project, 'report.pdf')
  writeFileSync(pdfPath, '%PDF-1.4\nhello')
  const cssPath = join(project, 'style.css')
  writeFileSync(cssPath, 'body { color: red; }')
  const envPath = join(project, '.env')
  writeFileSync(envPath, 'SECRET_KEY=top-secret')
  const svgPath = join(project, 'icon.svg')
  writeFileSync(svgPath, '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')
  const htmlPath = join(project, 'index.html')
  writeFileSync(htmlPath, '<!doctype html><link rel="stylesheet" href="style.css"><h1>Hi</h1>')
  mkdirSync(join(project, 'sub'))
  writeFileSync(join(project, 'sub', 'note.txt'), 'nested note')
  const homeHtmlPath = join(work, 'home.html')
  writeFileSync(homeHtmlPath, '<!doctype html><h1>Home</h1>')
  writeFileSync(join(work, 'home-sibling.txt'), 'private')

  const canvases = new Canvases({
    store: canvasStore,
    root: () => root,
    port: () => 45678,
    onChange: () => {},
    home: work,
  })

  // Regular non-HTML file: served directly with exact MIME and sandboxed CSP; sibling files are NOT exposed.
  const pdfState = canvases.showFile('main', pdfPath)
  assert.equal(pdfState.open, true)
  assert.equal(pdfState.title, 'report.pdf')
  assert.ok(pdfState.url?.startsWith('http://127.0.0.1:45678/canvas-file/'))
  const pdfPathName = new URL(pdfState.url!).pathname
  const pdfRes = serveResponse(canvases, pdfPathName)
  assert.equal(pdfRes.handled, true)
  assert.equal(pdfRes.status, 200)
  assert.equal(pdfRes.headers['content-type'], 'application/pdf')
  assert.match(String(pdfRes.headers['content-security-policy']), /^sandbox;/)
  assert.equal(pdfRes.body.toString('utf8'), '%PDF-1.4\nhello')
  // Reject non-loopback Host headers (DNS rebinding).
  assert.equal(serveResponse(canvases, pdfPathName, 'attacker.example:45678').status, 403)
  const pdfKey = pdfPathName.split('/')[2]
  assert.equal(serveResponse(canvases, `/canvas-file/${pdfKey}/style.css`).handled, false)

  // HTML file in a subfolder: serves HTML and non-hidden sibling assets with external-exfil-blocking CSP, blocking dotfiles and traversal.
  const htmlState = canvases.showFile('main', htmlPath)
  const htmlKey = new URL(htmlState.url!).pathname.split('/')[2]
  const htmlRes = serveResponse(canvases, `/canvas-file/${htmlKey}/index.html`)
  assert.equal(htmlRes.handled, true)
  assert.equal(htmlRes.headers['content-type'], 'text/html; charset=utf-8')
  assert.match(String(htmlRes.headers['content-security-policy']), /connect-src 'self'/)
  assert.match(String(htmlRes.headers['content-security-policy']), /form-action 'none'/)
  const cssRes = serveResponse(canvases, `/canvas-file/${htmlKey}/style.css`)
  assert.equal(cssRes.handled, true)
  assert.equal(cssRes.headers['content-type'], 'text/css; charset=utf-8')
  assert.equal(cssRes.body.toString('utf8'), 'body { color: red; }')
  const svgRes = serveResponse(canvases, `/canvas-file/${htmlKey}/icon.svg`)
  assert.equal(svgRes.handled, true)
  assert.match(String(svgRes.headers['content-security-policy']), /^sandbox;/)
  assert.equal(serveResponse(canvases, `/canvas-file/${htmlKey}/.env`).handled, false)
  assert.equal(serveResponse(canvases, `/canvas-file/${htmlKey}/..%2F${secretPath.split('/').slice(-2).join('%2F')}`).handled, false)

  // HTML file directly in $HOME does not expose sibling files.
  const homeHtmlState = canvases.showFile('main', homeHtmlPath)
  const homeHtmlKey = new URL(homeHtmlState.url!).pathname.split('/')[2]
  assert.equal(serveResponse(canvases, `/canvas-file/${homeHtmlKey}/home.html`).handled, true)
  assert.equal(serveResponse(canvases, `/canvas-file/${homeHtmlKey}/home-sibling.txt`).handled, false)

  // Directory: renders HTML index hiding dotfiles and serves contained non-hidden files, blocking dotfiles and traversal.
  const dirState = canvases.showFile('main', project)
  const dirKey = new URL(dirState.url!).pathname.split('/')[2]
  const dirRes = serveResponse(canvases, `/canvas-file/${dirKey}/`)
  assert.equal(dirRes.handled, true)
  assert.match(String(dirRes.headers['content-security-policy']), /connect-src 'self'/)
  assert.match(dirRes.body.toString('utf8'), /report\.pdf/)
  assert.match(dirRes.body.toString('utf8'), /sub\//)
  assert.doesNotMatch(dirRes.body.toString('utf8'), /\.env/)
  assert.equal(serveResponse(canvases, `/canvas-file/${dirKey}/.env`).handled, false)
  const nestedRes = serveResponse(canvases, `/canvas-file/${dirKey}/sub/note.txt`)
  assert.equal(nestedRes.handled, true)
  assert.equal(nestedRes.body.toString('utf8'), 'nested note')
  assert.equal(serveResponse(canvases, `/canvas-file/${dirKey}/../outside/secret.txt`).handled, false)

  // Old key was cleared when owner opened a new file.
  assert.equal(serveResponse(canvases, pdfPathName).handled, false)
})
