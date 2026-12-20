import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import * as canvasStore from 'hobkin/src/cli/canvas.mjs'
import { Canvases } from '../src/canvases.ts'

function serveResponse(canvases: Canvases, url: string) {
  let status = 0
  let headers: Record<string, unknown> = {}
  let body: Buffer = Buffer.alloc(0)
  const req = { method: 'GET', url } as IncomingMessage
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
  const pdfPath = join(work, 'report.pdf')
  writeFileSync(pdfPath, '%PDF-1.4\nhello')
  const cssPath = join(work, 'style.css')
  writeFileSync(cssPath, 'body { color: red; }')
  const htmlPath = join(work, 'index.html')
  writeFileSync(htmlPath, '<!doctype html><link rel="stylesheet" href="style.css"><h1>Hi</h1>')
  mkdirSync(join(work, 'sub'))
  writeFileSync(join(work, 'sub', 'note.txt'), 'nested note')

  const canvases = new Canvases({
    store: canvasStore,
    root: () => root,
    port: () => 45678,
    onChange: () => {},
    home: work,
  })

  // Regular non-HTML file: served directly with exact MIME; sibling files are NOT exposed.
  const pdfState = canvases.showFile('main', pdfPath)
  assert.equal(pdfState.open, true)
  assert.equal(pdfState.title, 'report.pdf')
  assert.ok(pdfState.url?.startsWith('http://127.0.0.1:45678/canvas-file/'))
  const pdfPathName = new URL(pdfState.url!).pathname
  const pdfRes = serveResponse(canvases, pdfPathName)
  assert.equal(pdfRes.handled, true)
  assert.equal(pdfRes.status, 200)
  assert.equal(pdfRes.headers['content-type'], 'application/pdf')
  assert.equal(pdfRes.body.toString('utf8'), '%PDF-1.4\nhello')
  const pdfKey = pdfPathName.split('/')[2]
  assert.equal(serveResponse(canvases, `/canvas-file/${pdfKey}/style.css`).handled, false)

  // HTML file: serves both HTML and sibling assets under its directory, blocking traversal outside.
  const htmlState = canvases.showFile('main', htmlPath)
  const htmlKey = new URL(htmlState.url!).pathname.split('/')[2]
  const htmlRes = serveResponse(canvases, `/canvas-file/${htmlKey}/index.html`)
  assert.equal(htmlRes.handled, true)
  assert.equal(htmlRes.headers['content-type'], 'text/html; charset=utf-8')
  const cssRes = serveResponse(canvases, `/canvas-file/${htmlKey}/style.css`)
  assert.equal(cssRes.handled, true)
  assert.equal(cssRes.headers['content-type'], 'text/css; charset=utf-8')
  assert.equal(cssRes.body.toString('utf8'), 'body { color: red; }')
  assert.equal(serveResponse(canvases, `/canvas-file/${htmlKey}/..%2F${secretPath.split('/').slice(-2).join('%2F')}`).handled, false)

  // Directory: renders HTML index and serves contained files, blocking traversal outside.
  const dirState = canvases.showFile('main', work)
  const dirKey = new URL(dirState.url!).pathname.split('/')[2]
  const dirRes = serveResponse(canvases, `/canvas-file/${dirKey}/`)
  assert.equal(dirRes.handled, true)
  assert.match(dirRes.body.toString('utf8'), /report\.pdf/)
  assert.match(dirRes.body.toString('utf8'), /sub\//)
  const nestedRes = serveResponse(canvases, `/canvas-file/${dirKey}/sub/note.txt`)
  assert.equal(nestedRes.handled, true)
  assert.equal(nestedRes.body.toString('utf8'), 'nested note')
  assert.equal(serveResponse(canvases, `/canvas-file/${dirKey}/../outside/secret.txt`).handled, false)

  // Old key was cleared when owner opened a new file.
  assert.equal(serveResponse(canvases, pdfPathName).handled, false)
})
