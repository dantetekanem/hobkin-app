import { test, expect } from 'bun:test'
import { createServer } from 'node:http'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { spawn } from 'node:child_process'
import { IntegrationControl } from '../src/integration-control.ts'
import { integrationControlHttp } from '../src/integration-control-http.ts'
import { integrationInventoryHttp } from '../src/integration-inventory-http.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('public integration commands bind home and require observed receipts from scripted host', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hobkin-integration-cli-')))
  const token = 'fixture-secret-not-for-output'
  await mkdir(join(home, 'client'))
  let running = false
  let consent = false
  let confirmationAvailable = true
  let falseReceipt = false
  let live = true
  let menuVisible = true
  let screenMounted = false
  let wrongUiReceipt = false
  let revision = 1
  let ownerEpoch = 'fixture-epoch'
  let observation: 'no-window' | 'current' | 'covered' | 'rotated' | 'wrong-id' | 'wrong-home' | 'private' | 'undeclared' | 'uncommitted' | 'spotlight' | 'spotlight-empty' = 'no-window'
  const requests: string[] = []
  let prompts = 0
  const capture = () => live ? { home, epoch: ownerEpoch, catalog: [{ id: 'fixture', running }] } : null
  const control = new IntegrationControl({
    capture,
    confirm: async change => { prompts++; expect(change.id).toBe('fixture'); if (!confirmationAvailable) throw Error('fixture confirmation unavailable'); return consent },
    setRunning: async (_id, next, guard) => { guard(); running = next },
  })
  const serveControl = integrationControlHttp(token, capture, control)
  const row = () => ({ id: 'fixture', name: 'Fixture integration', running, state: running ? 'running' : 'paused', screens: [] })
  const detail = () => ({ ...row(), installed: true, registered: running, external: false, declaredScreens: ['fixture-screen'], commands: [{ id: 'fixture.action', runs: 'view', available: running ? null : false }], workflows: { declared: false, available: running ? null : [] }, contributions: { menu: null, status: null, home: null, search: null }, private: token })
  // Exercise real unavailable-vs-paused projection with an admitted fixture source, without
  // depending on another feature's native Browser startup or actual user preferences.
  const serveInventory = integrationInventoryHttp(token, () => home, () => ({
    catalog: [row(), { id: 'unavailable', name: 'Unavailable', running: false }],
    reviewedScreens: [], epoch: ownerEpoch,
    details: [{ id: 'fixture', paused: !running, external: false, declaredScreens: ['fixture-screen'], commands: [], workflowFolder: false },
      { id: 'unavailable', paused: false, external: false, declaredScreens: [], commands: [], workflowFolder: false }],
  }))
  const server = createServer(async (request, response) => {
    requests.push(request.url!)
    const reply = (status: number, payload: object) => response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(payload))
    if (request.headers.authorization !== `Bearer ${token}` || request.headers['x-hobkin-home'] !== encodeURIComponent(home)) return reply(403, { ok: false })
    if (!live) return reply(503, { ok: false })
    if (request.method === 'GET' && request.url === '/integrations/list' && serveInventory(request, response)) return
    if (request.method === 'GET' && ['/integrations/show/fixture', '/integrations/capabilities/fixture'].includes(request.url!)) return reply(200, { ok: true, home, epoch: ownerEpoch, integration: detail() })
    if (request.method === 'POST' && request.url === '/ui/run') {
      const parts: Buffer[] = []
      for await (const chunk of request) parts.push(Buffer.from(chunk))
      const { v, action } = JSON.parse(Buffer.concat(parts).toString())
      if (v !== 1 || action.kind !== 'shell' || action.id !== 'fixture' || (action.screen !== undefined && action.screen !== 'fixture-screen')) return reply(409, { ok: false, error: { code: 'unavailable', message: 'scripted unavailable' } })
      if (!running) return reply(409, { ok: false, error: { code: 'unavailable', message: 'scripted unavailable' } })
      if (action.op === 'integration-capabilities') {
        if (observation === 'rotated') ownerEpoch = 'replacement-epoch'
        if (action.epoch !== ownerEpoch || observation === 'no-window' || observation === 'covered') return reply(409, { ok: false, error: { code: 'unavailable', message: 'scripted unavailable' } })
        if (observation === 'spotlight' || observation === 'spotlight-empty') {
          return reply(200, { ok: true, home, windowId: 'fixture-window', view: { screen: 'spotlight', revision, visible: true, overlay: 'spotlight', focus: null, selection: null, overlayStack: ['spotlight'], surface: 'spotlight', integrationCapabilities: { scope: 'spotlight', integration: 'fixture', screens: [], home: null, spotlight: observation === 'spotlight' ? [{ kind: 'tip', ref: 0 }] : [] } } })
        }
        const screen = { id: observation === 'undeclared' ? 'other-screen' : 'fixture-screen', pinned: menuVisible, rendered: true, kind: 'bundled', ...(observation === 'uncommitted' ? {} : { indicator: { icon: 'target', tone: 'ok', badge: true, progress: false, rows: [{ kind: 'ask', tone: null }], footerAsk: false } }) }
        return reply(200, { ok: true, home: observation === 'wrong-home' ? `${home}-wrong` : home, windowId: 'fixture-window', view: { screen: 'home', revision, visible: true, overlay: null, focus: 'screen', selection: null, integrationCapabilities: { integration: observation === 'wrong-id' ? 'wrong-id' : 'fixture', screens: [screen], home: observation === 'uncommitted' ? null : [], spotlight: null, ...(observation === 'private' ? { label: token } : {}) } } })
      }
      if (action.op === 'open-target' && action.target === 'integration') {
        screenMounted = true
        return reply(200, { ok: true, home, windowId: 'fixture-window', view: { screen: 'integration-screen', revision: revision++, visible: true, overlay: null, focus: 'screen', selection: 'integration-screen:fixture-screen', integrationRoute: { id: wrongUiReceipt ? 'wrong-id' : 'fixture', screen: 'fixture-screen' } } })
      }
      if (action.op === 'integration-menu' && typeof action.visible === 'boolean' && screenMounted) {
        menuVisible = action.visible
        return reply(200, { ok: true, home, windowId: 'fixture-window', view: { screen: 'integration-screen', revision: revision++, visible: true, overlay: null, focus: 'screen', selection: 'integration-screen:fixture-screen', effect: 'integration-menu', integrationMenu: { id: 'fixture', screen: 'fixture-screen', visible: wrongUiReceipt ? !menuVisible : menuVisible } } })
      }
      return reply(409, { ok: false, error: { code: 'unavailable', message: 'scripted unavailable' } })
    }
    if (!falseReceipt && serveControl(request, response)) return
    if (request.method === 'POST' && request.url === '/integrations/control') {
      const parts: Buffer[] = []
      for await (const chunk of request) parts.push(Buffer.from(chunk))
      const action = JSON.parse(Buffer.concat(parts).toString())
      if (action.v !== 1 || action.id !== 'fixture' || typeof action.running !== 'boolean' || action.preview !== false) return reply(400, { ok: false })
      const previous = running
      running = action.running
      return reply(200, { ok: true, home, id: action.id, previous, running: !running, preview: false })
    }
    return reply(404, { ok: false })
  })
  try {
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    await writeFile(join(home, 'client', 'host.json'), JSON.stringify({ port: (server.address() as { port: number }).port, token }))
    const cli = (...args: string[]) => new Promise<{ status: number | null; out: string; err: string }>((resolve, reject) => {
      const child = spawn(process.execPath, [entry, ...args, '--home', home], { cwd: home, env: { HOME: home, HOBKIN_HOME: home, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'] })
      let out = '', err = ''
      child.stdout.on('data', chunk => { out += chunk })
      child.stderr.on('data', chunk => { err += chunk })
      child.on('error', reject)
      child.on('close', status => resolve({ status, out, err }))
    })
    const run = (...args: string[]) => cli('integrations', ...args)
    const paused = await run('list', '--paused', '--json')
    expect(paused.status).toBe(0)
    expect(JSON.parse(paused.out)).toEqual([row()])
    const unavailable = await run('list', '--json')
    expect(JSON.parse(unavailable.out)[1].state).toBe('unavailable')
    const count = requests.length
    expect((await run('list', '--active', '--paused')).status).not.toBe(0)
    expect((await run('enable', 'fixture', '--approved')).status).not.toBe(0)
    expect((await run('menu', 'show', 'fixture')).status).not.toBe(0)
    expect(requests).toHaveLength(count)
    const show = await run('show', 'fixture', '--json')
    expect(show.status).toBe(0)
    expect(JSON.parse(show.out).declaredScreens).toEqual(['fixture-screen'])
    expect(JSON.parse(show.out).home).toBe(home)
    expect(JSON.parse(show.out).ownerEpoch).toBe('fixture-epoch')
    expect(Number.isFinite(Date.parse(JSON.parse(show.out).receivedAt))).toBe(true)
    expect(show.out).not.toContain(token)
    const beforePaused = requests.length
    const capabilities = await run('capabilities', 'fixture')
    expect(capabilities.status).toBe(0)
    expect(capabilities.out).toContain('not observed')
    expect(requests.slice(beforePaused)).toEqual(['/integrations/capabilities/fixture'])
    for (const help of [await cli('--help'), await run('--help')]) {
      expect(help.status).toBe(0)
      expect(help.out).toContain('enable|disable ID [--preview]')
      expect(help.out).toContain('never open or focus it')
    }
    const preview = await run('enable', 'fixture', '--preview', '--json')
    expect(preview.status).toBe(0)
    expect(JSON.parse(preview.out)).toEqual({ id: 'fixture', previous: false, requestedRunning: true, preview: true, applied: false, affectedScreens: null, affectedWorkflows: null })
    expect(prompts).toBe(0)
    expect(running).toBe(false)
    const pending = await run('enable', 'fixture')
    expect(pending.status).not.toBe(0)
    expect(pending.out).toBe('')
    expect(pending.err).toContain('cancelled')
    expect(prompts).toBe(1)
    expect(running).toBe(false)
    confirmationAvailable = false
    const unavailableConfirmation = await run('enable', 'fixture')
    expect(unavailableConfirmation.status).not.toBe(0)
    expect(unavailableConfirmation.err).toContain('unavailable')
    expect(unavailableConfirmation.out).toBe('')
    expect(running).toBe(false)
    confirmationAvailable = true
    consent = true // Scripted independent human decision, never a CLI flag.
    const enabled = await run('enable', 'fixture', '--json')
    expect(enabled.status).toBe(0)
    expect(JSON.parse(enabled.out)).toEqual({ id: 'fixture', previous: false, running: true, observed: true })
    expect(prompts).toBe(3)
    expect(JSON.parse((await run('list', '--active', '--json')).out)).toEqual([row()])
    // The named snapshot reads only; its absence must not look like empty contributions.
    const unknown = { menu: null, status: null, home: null, search: null }
    const snapshot = async () => {
      const result = await run('capabilities', 'fixture', '--json')
      expect(result.status).toBe(0)
      expect(result.out).not.toContain(token)
      return JSON.parse(result.out)
    }
    expect((await snapshot()).contributions).toEqual(unknown)
    observation = 'current'
    const beforeRead = requests.length
    const joined = (await snapshot()).contributions
    expect(requests.slice(beforeRead)).toEqual(['/integrations/capabilities/fixture', '/ui/run'])
    expect(joined).toEqual({ menu: [{ id: 'fixture-screen', pinned: true, rendered: true, kind: 'bundled' }], status: [{ id: 'fixture-screen', indicator: { icon: 'target', tone: 'ok', badge: true, progress: false, rows: [{ kind: 'ask', tone: null }], footerAsk: false } }], home: [], search: null })
    expect(screenMounted).toBe(false)
    expect(menuVisible).toBe(true)
    observation = 'uncommitted'
    expect((await snapshot()).contributions).toEqual({ ...unknown, menu: joined.menu })
    observation = 'spotlight'
    expect((await snapshot()).contributions).toEqual({ ...unknown, search: [{ kind: 'tip', ref: 0 }] })
    observation = 'spotlight-empty'
    expect((await snapshot()).contributions).toEqual({ ...unknown, search: [] })
    for (const reject of ['covered', 'wrong-id', 'wrong-home', 'private', 'undeclared', 'rotated'] as const) {
      observation = reject
      expect((await snapshot()).contributions).toEqual(unknown)
    }
    observation = 'current'
    expect((await snapshot()).ownerEpoch).toBe('replacement-epoch')
    expect(screenMounted).toBe(false)
    expect(menuVisible).toBe(true)
    expect(prompts).toBe(3)
    const noop = await run('enable', 'fixture', '--json')
    expect(noop.status).toBe(0)
    expect(JSON.parse(noop.out)).toEqual({ id: 'fixture', previous: true, running: true, observed: true })
    expect(prompts).toBe(3)
    const browser = await run('disable', 'browser')
    expect(browser.status).not.toBe(0)
    expect(browser.err).toContain('forbidden')
    expect(prompts).toBe(3)
    const opened = await cli('open', 'integration', 'fixture', '--screen', 'fixture-screen', '--json')
    expect(opened.status).toBe(0)
    expect(JSON.parse(opened.out).view.integrationRoute).toEqual({ id: 'fixture', screen: 'fixture-screen' })
    expect((await cli('open', 'integration', 'fixture')).status).toBe(0)
    const hidden = await run('menu', 'hide', 'fixture', '--screen', 'fixture-screen', '--json')
    expect(hidden.status).toBe(0)
    expect(menuVisible).toBe(false)
    expect(JSON.parse(hidden.out).view.integrationMenu).toEqual({ id: 'fixture', screen: 'fixture-screen', visible: false })
    wrongUiReceipt = true
    expect((await cli('open', 'integration', 'fixture', '--screen', 'fixture-screen')).status).not.toBe(0)
    const wrongMenu = await run('menu', 'show', 'fixture', '--screen', 'fixture-screen')
    expect(wrongMenu.status).not.toBe(0)
    expect(wrongMenu.out).toBe('')
    wrongUiReceipt = false
    const shown = await run('menu', 'show', 'fixture', '--screen', 'fixture-screen', '--json')
    expect(shown.status).toBe(0)
    expect(JSON.parse(shown.out).view.integrationMenu.visible).toBe(true)
    falseReceipt = true
    const wrong = await run('disable', 'fixture')
    expect(wrong.status).not.toBe(0)
    expect(wrong.out).toBe('')
    expect(wrong.err).toContain('unconfirmed')
    expect(requests.filter(path => path === '/integrations/control')).toHaveLength(7)
    live = false
    const offline = await run('list', '--json')
    expect(offline.status).not.toBe(0)
    expect(offline.out).toBe('')
  } finally {
    server.close()
    await rm(home, { recursive: true, force: true })
  }
}, 120_000)
