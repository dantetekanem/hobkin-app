import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { test } from 'node:test'

// The mounted renderer, host singleton and visual doubles must not leak into other tests.
if (process.env.HOBKIN_WORKFLOW_JOURNEY !== '1') {
  test('public workflow commands reach the exact mounted focus-only control', { timeout: 45000 }, async () => {
    const temp = realpathSync(mkdtempSync(join(tmpdir(), 'workflow-public-journey-')))
    try {
      const { stdout, stderr } = await promisify(execFile)(process.execPath, ['test', fileURLToPath(import.meta.url)], { timeout: 40000, env: { HOME: temp, XDG_CONFIG_HOME: temp, HOBKIN_HOME: join(temp, 'home'), HOBKIN_WORKFLOW_JOURNEY: '1', PATH: process.env.PATH ?? '' } })
      assert.match(stdout + stderr, /1 pass/)
    } finally { rmSync(temp, { recursive: true, force: true }) }
  })
} else {
  test('authenticated CLI inventory and native workflow adapter are read/focus only', { timeout: 35000 }, async t => {
    const home = process.env.HOBKIN_HOME!, temp = process.env.HOME!
    assert.ok(temp.includes('workflow-public-journey-'))
    assert.equal(home, join(temp, 'home'))
    const { hostFor, afterTest } = await import('../../host/test/support.ts')
    const { DEV_UI_ORIGIN } = await import('../../host/src/access.ts')
    const { Type } = await import('typebox')
    const { defineIntegration } = await import('../../shared/integration/manifest.ts')
    const { createStore } = await import('zustand/vanilla')
    const { createElement } = await import('react')
    const { HostConnection } = await import('../src/lib/host/connection.ts')
    const { applyHostMessage, applyLink, initialHostState, isLive } = await import('../src/lib/host/state.ts')
    const { mountView, readViews, passing } = await import('./view-draws.ts')
    const ids = ['alpha', 'beta', 'held']
    const calls: string[] = [], started: string[] = []
    const modules = ids.map(id => {
      const workflows = join(temp, id, 'workflows')
      mkdirSync(workflows, { recursive: true })
      writeFileSync(join(workflows, 'digest.md'), '---\n{"title":"Same digest","on":["press"]}\n---\nPrivate fixture prompt.\n')
      return { folder: id, manifest: defineIntegration({ id, name: id, line: 'Disposable fixture', screens: [], commands: { [`${id}.probe`]: { description: 'Fixture probe', runs: 'host', args: Type.Object({}) } } }), workflows,
        host: () => ({ handlers: { [`${id}.probe`]: () => { throw Error('Unexpected probe') } }, start: () => { started.push(id) }, beforeCommand: (call: { name: string }) => { if (call.name.startsWith('workflow.') || call.name.startsWith('integration.')) calls.push(call.name) } }) }
    })
    const switches = join(home, 'runtime', 'workflows.json')
    mkdirSync(join(home, 'runtime'), { recursive: true })
    writeFileSync(switches, JSON.stringify({ version: 1, switches: { 'beta/digest': { enabled: false, at: new Date(0).toISOString() } } }))
    mkdirSync(join(home, 'client', 'paused-integrations'), { recursive: true })
    writeFileSync(join(home, 'client', 'paused-integrations', 'held'), '')
    let providerCalls = 0
    const host = await hostFor(t, { root: home, keychain: false, integrationFolder: modules, scripted: { reply: () => { providerCalls++; throw Error('Unexpected provider call') } } })
    const store = createStore(() => initialHostState)
    let drive: ReturnType<typeof import('../src/app/ui-drive.ts').createUiDrive> | undefined
    const connection = new HostConnection({ discover: async () => ({ url: host.url, token: host.token }), createSocket: url => new WebSocket(url, { headers: { origin: DEV_UI_ORIGIN } } as unknown as string[]) as unknown as import('../src/lib/host/connection.ts').SocketLike, onMessage: message => store.setState(s => applyHostMessage(s, message), true), onLink: link => store.setState(s => applyLink(s, link), true), createUiDrive: () => drive! })
    Object.assign(globalThis, { location: { search: '' }, __hobkinHost: { store, connection, holds: 0 }, requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: clearTimeout })
    // These paint-only doubles preserve the real Workflows row, accessible state and callback wiring.
    readViews({ 'app/Reveal.tsx': { Rise: passing }, 'features/integrations/ServiceMark.tsx': { ServiceMark: () => null }, 'components/ui/button.tsx': { Button: ({ children, ...props }: any) => createElement('button', props, children) }, 'components/ui/switch.tsx': { Switch: ({ checked, onCheckedChange, ...props }: any) => createElement('button', { ...props, role: 'switch', 'aria-checked': checked, onClick: () => onCheckedChange(!checked) }) } })
    const { useView } = await import('../src/app/view-store.ts')
    const { useRoutines } = await import('../src/features/routines/store.ts')
    const { Workflows } = await import('../src/features/routines/Workflows.tsx')
    const { createUiDrive } = await import('../src/app/ui-drive.ts')
    const { mountedWorkflowTarget } = await import('../src/app/workflow-target-window.ts')
    useView.setState({ screen: 'routines', trail: [], veil: null, spotlight: false })
    const mounted = await mountView(() => createElement('section', null, createElement(Workflows, { now: Date.now() })), true)
    try {
      type N = typeof mounted.container
      const proto = Object.getPrototypeOf(mounted.container), oldMatch = proto.matches
      const children = (node: N, selector: string): N[] => node.childNodes.flatMap(child => [...(child.matches(selector) ? [child] : []), ...children(child, selector)])
      proto.matches = function(this: N, selector: string) { return selector.split(',').some(part => { part = part.trim(); if (part === ':disabled') return this.disabled; const m = /^\[([^=\]]+)(?:="([^"]*)")?\]$/.exec(part); return m ? m[1]! in this.attributes && (m[2] === undefined || String(this.attributes[m[1]!]) === m[2]) : oldMatch.call(this, part) }) }
      proto.querySelectorAll = function(this: N, selector: string) { return children(this, selector) }
      proto.getAttribute = function(this: N, key: string) { return key in this.attributes ? String(this.attributes[key]) : null }
      Object.defineProperty(proto, 'tabIndex', { get(this: N) { return Number(this.attributes.tabindex ?? 0) } })
      proto.focus = function(this: N) { Object.assign(document, { activeElement: this }) }
      let clicks = 0
      proto.click = () => { clicks++; throw Error('Unexpected native click') }
      const drawn = (node: Element | null | undefined): node is HTMLElement => !!node?.isConnected
      const adapter = mountedWorkflowTarget(drawn, () => true)
      let replace = false
      drive = createUiDrive({ observe: () => ({ screen: 'routines', routeKey: 'routines', owner: mounted.container.firstChild!, visible: true, overlay: null, controls: [], focus: null, selection: null }) as unknown as import('../src/app/ui-drive.ts').UiDriveObservation, currentScreen: () => 'routines', subscribeView: useView.subscribe, navigate: () => { throw Error('Unexpected navigation') }, wait: () => new Promise(resolve => setTimeout(resolve, 16)), openWorkflowTarget: (action, before, mayAct) => {
        const land = adapter(action, before, mayAct)
        if (replace && land) {
          replace = false
          writeFileSync(join(temp, 'alpha', 'workflows', 'digest.md'), '---\n{"title":"Same digest","on":["press"]}\n---\nReplacement fixture source.\n')
        }
        return land
      } })
      afterTest(t, () => connection.stop())
      connection.start()
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { stop(); reject(Error('Admitted beta workflow snapshot unavailable')) }, 10000)
        const stop = store.subscribe(s => { if (isLive(s) && s.snapshotReady && s.snapshot.connection === 'connected' && Array.isArray(s.snapshot.schedules) && s.snapshot.schedules.some((r: any) => r.id === 'beta/digest')) { clearTimeout(timer); stop(); resolve() } })
      })
      const entry = fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
      const run = (...args: string[]) => new Promise<{ code: number; out: string; err: string }>(resolve => execFile(process.execPath, [entry, 'workflows', ...args, '--home', home], { cwd: temp, timeout: 10000, env: { HOME: temp, HOBKIN_HOME: home, PATH: process.env.PATH ?? '' } }, (error, out, err) => resolve({ code: error ? 1 : 0, out, err })))
      const ok = async (...args: string[]) => { const r = await run(...args, '--json'); assert.equal(r.code, 0, r.err); return JSON.parse(r.out) }
      const reject = async (args: string[], pattern: RegExp) => { const r = await run(...args); assert.notEqual(r.code, 0); assert.equal(r.out, ''); assert.match(r.err, pattern) }
      const beforeSwitches = readFileSync(switches, 'utf8'), beforeRuns = JSON.stringify(store.getState().snapshot.telemetry?.runs), beforeCalls = [...calls], beforeStarts = [...started]
      assert.deepEqual([...beforeStarts].sort(), ['alpha', 'beta'])
      assert.equal(providerCalls, 0)
      assert.deepEqual(beforeCalls, [])
      const list = await ok('list')
      assert.deepEqual(list.integrations.map((x: any) => [x.id,x.state]).sort(), [['alpha','running'],['beta','running'],['held','paused']])
      assert.deepEqual(list.workflows.map((x: any) => [x.id,x.title,x.state]).sort(), [['alpha/digest','Same digest','enabled'],['beta/digest','Same digest','disabled']])
      assert.doesNotMatch(JSON.stringify(list), /Private fixture prompt/)
      assert.equal((await ok('show','beta/digest')).enabled, false)
      assert.equal((await ok('show','alpha/digest')).enabled, true)
      await reject(['show','held/digest'], /paused/)
      await reject(['run','beta/digest'], /Nothing ran/)
      assert.equal(document.activeElement, undefined)
      const handoff = async (operation: string, id: string, control: string) => {
        const receipt = await ok(operation,id)
        assert.deepEqual([receipt.id,receipt.operation,receipt.handedOff,receipt.executed],[id,operation,true,false])
        const row = children(mounted.container,'[data-workflow-row]').find(n => n.dataset.workflowRow === id)!
        const target = children(row,`[data-workflow-control="${control}"]`)[0]
        assert.ok(target)
        assert.equal(document.activeElement, target)
      }
      assert.equal(useRoutines.getState().sample, null)
      await handoff('run','alpha/digest','run')
      await handoff('disable','alpha/digest','switch')
      await handoff('enable','beta/digest','switch')
      const text = await run('run','alpha/digest'); assert.equal(text.code,0,text.err); assert.match(text.out,/Not run or changed/); assert.doesNotMatch(text.out,/started/i)
      const focusedBeforeSample = document.activeElement
      useRoutines.setState({ sample:'full' })
      await reject(['enable','beta/digest'], /unavailable/i)
      assert.equal(document.activeElement, focusedBeforeSample)
      useRoutines.setState({ sample:null })
      replace = true
      await reject(['run','alpha/digest'], /stale/i)
      assert.equal(clicks,0)
      assert.equal(providerCalls,0)
      assert.deepEqual(started,beforeStarts)
      assert.deepEqual(calls,beforeCalls)
      assert.equal(readFileSync(switches,'utf8'),beforeSwitches)
      assert.equal(JSON.stringify(store.getState().snapshot.telemetry?.runs),beforeRuns)
    } finally { drive?.dispose(); connection.stop(); await mounted.unmount() }
  })
}
