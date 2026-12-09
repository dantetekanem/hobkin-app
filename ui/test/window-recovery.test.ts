import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { runInNewContext } from 'node:vm'

// A fresh document shares only its saved failures with the previous document.
function openWindow(storage = new Map<string, string>()) {
  const panel = { hidden: true }
  let reloads=0
  const detail = { textContent: '' }
  const listeners = new Map<string, (event: object) => void>()
  let timeout: (() => void) | undefined
  const page = {
    location: {reload:()=>{reloads++}},
    document: { getElementById: (id: string) => id === 'window-recovery' ? panel : detail },
    localStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) },
    addEventListener: (name: string, fn: (event: object) => void) => listeners.set(name, fn),
    setTimeout: (fn: () => void) => { timeout = fn }, clearTimeout: () => { timeout = undefined },
  }
  const source = readFileSync(new URL('../public/window-recovery.js', import.meta.url), 'utf8')
  runInNewContext(source, { ...page, window: page })
  return { api: (page as typeof page & { hobkinRecovery: NonNullable<Window['hobkinRecovery']> }).hobkinRecovery,
    panel, detail, storage,reloads:()=>reloads, expire: () => timeout?.(), listeners }
}

test('startup and root failures leave recovery outside React and keep evidence across window launches', () => {
  const first = openWindow()
  assert.equal(first.api.status?.(), 'starting')
  first.api.fail('startup', new Error('module failed'))
  assert.equal(first.panel.hidden, false)
  assert.equal(first.api.status?.(), 'window-error')
  assert.match(first.detail.textContent, /module failed/)
  const next = openWindow(first.storage)
  assert.equal(next.api.status?.(), 'starting')
  next.api.ready()
  assert.equal(next.api.status?.(), 'ready')
  next.expire()
  assert.equal(next.panel.hidden, true)
  next.api.record('chat', new Error('broken chat'))
  assert.equal(next.panel.hidden, true, 'a contained error must not cover the rest of the window')
  next.api.fail('window', new Error('render failed'))
  assert.equal(next.api.status?.(), 'window-error')
  assert.equal(next.panel.hidden, false)
  const saved = JSON.parse(next.storage.get('hobkin-window-failures')!)
  assert.deepEqual(saved.map((failure: { phase: string }) => failure.phase), ['startup', 'chat', 'window'])
  assert.match(saved[0].message, /module failed/)
})

test('a stalled startup gets a reload control; a late successful first draw clears it', () => {
  const win = openWindow()
  win.expire()
  assert.equal(win.panel.hidden, false)
  win.api.ready()
  assert.equal(win.panel.hidden, true)
  win.api.reload?.()
  assert.equal(win.reloads(),1)
})

test('an entry module that cannot load gets recovery without waiting for the timeout', () => {
  const win = openWindow()
  win.listeners.get('error')!({ target: { tagName: 'SCRIPT', type: 'module' } })
  assert.equal(win.panel.hidden, false)
})
