import assert from 'node:assert/strict'
import { once } from 'node:events'
import { execFile, spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { WebSocket } from 'ws'
import { createJSONStorage } from 'zustand/middleware'
import { APP_ORIGIN } from '../../host/src/access.ts'
import { UiDrive } from '../../host/src/ui-drive.ts'
import { uiDriveHttp } from '../../host/src/ui-drive-http.ts'
import { listen } from '../../host/src/server.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const token = 'fixture-routine-list-token'

test('CLI routine view and offered group refs reach the authenticated mounted list without running schedules', { timeout: 45_000 }, async t => {
  // The store captures storage once at module load. Other render fixtures may already have loaded
  // it without storage; give this real-socket journey its own module graph, as in the Settings test.
  const isolated = 'HOBKIN_TEST_ROUTINE_LIST_CHILD'
  if (process.env[isolated] !== '1') {
    await promisify(execFile)(process.execPath, ['test', '--timeout', '30000', fileURLToPath(import.meta.url)], {
      env: { ...process.env, [isolated]: '1' }, timeout: 35_000,
    })
    return
  }
  // Install the fixture storage before importing the stores in the child.
  const priorLocalStorage = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')
  const priorWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const stored = new Map<string, string>()
  const localStorage = {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => { stored.set(key, value) },
    removeItem: (key: string) => { stored.delete(key) },
  }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: localStorage })
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { ...(priorWindow?.value ?? {}), localStorage } })

  const [{ mountedRoutineWindow }, { createUiDrive }, { hostStore }, { initialHostState }, { useRoutines, routinesHost }] = await Promise.all([
    import('../src/app/routine-window.ts'),
    import('../src/app/ui-drive.ts'),
    import('../src/lib/host/client.ts'),
    import('../src/lib/host/state.ts'),
    import('../src/features/routines/store.ts'),
  ])
  const priorPersist = useRoutines.persist.getOptions()
  useRoutines.persist.setOptions({ storage: createJSONStorage(() => localStorage) })
  const priorRoutines = useRoutines.getState()
  const priorHost = hostStore.getState()
  const priorRun = routinesHost.run
  const priorTemplates = routinesHost.templates
  let scheduleCommands = 0
  routinesHost.run = (async () => { scheduleCommands++; throw Error('fixture must not run a schedule command') }) as never
  routinesHost.templates = (async () => { scheduleCommands++; throw Error('fixture must not request templates') }) as never

  const daily = { id: 'daily-fixture', title: 'Daily fixture', enabled: true, cadence: 'daily' as const, at: '09:00', timezone: 'UTC', harness: 'pi' as const, model: null, effort: 'low', cwd: '/fixture', context: [], path: '/fixture/routines/daily/daily-fixture.md', prompt: 'Fixture only', expectedDefinition: 'a'.repeat(64) }
  const weekly = { id: 'weekly-fixture', title: 'Weekly fixture', enabled: true, cadence: 'weekly' as const, weekday: 1, at: '10:00', timezone: 'UTC', harness: 'pi' as const, model: null, effort: 'low', cwd: '/fixture', context: [], path: '/fixture/routines/weekly/weekly-fixture.md', prompt: 'Fixture only', expectedDefinition: 'b'.repeat(64) }
  hostStore.setState({ ...initialHostState, home: '/fixture', link: 'open', owner: { state: 'live', limits: { images: 4, imageBytes: 1_000_000 } }, snapshotReady: true, snapshot: { connection: 'connected', schedules: [daily, weekly] } }, true)
  useRoutines.setState({
    data: { routines: [daily, weekly], errors: [], logs: {}, memory: {}, reports: {}, running: {}, changedAt: {}, templates: [] },
    sample: null, view: 'all', groups: { daily: false, weekly: false }, openId: null, openFrom: null, lit: null, pending: {}, refused: {}, deletion: null,
  })

  let covered = false
  let viewClicks = 0
  let groupClicks = 0
  const radios = (['all', 'week'] as const).map(value => ({
    tagName: 'BUTTON', type: 'button', tabIndex: 0, dataset: { value },
    getAttribute: (name: string) => name === 'type' ? 'button' : name === 'aria-checked' ? String(useRoutines.getState().view === value) : null,
    matches: () => false,
    click: () => { viewClicks++; useRoutines.getState().setView(value) },
  }))
  const radioGroup = { querySelectorAll: (selector: string) => selector === '[role="radio"]' ? radios : [] }
  const groupButtons = (['daily', 'weekly'] as const).map(group => ({
    tagName: 'BUTTON', tabIndex: 0,
    getAttribute: (name: string) => name === 'aria-controls' ? `routine-group-${group}` : name === 'aria-expanded' ? String(useRoutines.getState().groups[group] === true) : null,
    matches: () => false,
    click: () => { groupClicks++; useRoutines.getState().setGroup(group, useRoutines.getState().groups[group] !== true) },
  }))
  const owner = {
    querySelectorAll: (selector: string) => selector === '[role="radiogroup"][aria-label="Show"]' ? [radioGroup] : selector === '[aria-controls]' ? groupButtons : [],
  }
  const observation = () => ({ screen: 'routines', routeKey: 'routines', owner, visible: true, focus: null, overlay: covered ? 'dialog' : null, selection: null, controls: [] })
  const app = createUiDrive({
    observe: observation, currentScreen: () => 'routines', currentRoute: () => 'routines',
    subscribeView: () => () => {}, navigate: () => assert.fail('routine list requests must not navigate'),
    openRoutineWindow: mountedRoutineWindow((node): node is HTMLElement => Boolean(node), () => true),
    wait: async () => {},
  })

  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-routine-list-e2e-')))
  mkdirSync(join(root, 'client'))
  const hostDrive = new UiDrive({ root, captureEpoch: () => 'fixture-owner-epoch' })
  const server = await listen({ port: 0, token, origins: [APP_ORIGIN], dev: false, serve: uiDriveHttp(token, hostDrive), onConnection(socket, request) {
    hostDrive.open(socket, request.url)
    socket.on('message', data => hostDrive.receipt(socket, JSON.parse(String(data)), data))
  } })
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: server.port, token }))
  const window = new WebSocket(`ws://127.0.0.1:${server.port}/?ui=1&token=${token}`, { origin: APP_ORIGIN })
  const actions: unknown[] = []
  let handlerError: unknown
  window.on('message', data => {
    void (async () => {
      const request = JSON.parse(String(data))
      actions.push(request.action)
      const result = await app.run(request.action)
      window.send(JSON.stringify({ type: 'ui-receipt', id: request.id, ...result }))
    })().catch(error => { handlerError = error })
  })
  t.after(async () => {
    app.dispose()
    hostDrive.close()
    window.terminate()
    await server.close()
    rmSync(root, { recursive: true, force: true })
    useRoutines.setState(priorRoutines, true)
    hostStore.setState(priorHost, true)
    routinesHost.run = priorRun
    routinesHost.templates = priorTemplates
    useRoutines.persist.setOptions(priorPersist)
    if (priorLocalStorage) Object.defineProperty(globalThis, 'localStorage', priorLocalStorage)
    else Reflect.deleteProperty(globalThis, 'localStorage')
    if (priorWindow) Object.defineProperty(globalThis, 'window', priorWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  })
  await once(window, 'open')

  const run = (...args: string[]) => new Promise<{ status: number | null; stdout: string; stderr: string }>((resolve, reject) => {
    const child = spawn(process.execPath, [cli, 'routines', ...args, '--json', '--home', root], {
      cwd: root, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' }, stdio: ['ignore', 'pipe', 'pipe'],
    })
    let stdout = '', stderr = ''
    child.stdout.on('data', chunk => { stdout += chunk })
    child.stderr.on('data', chunk => { stderr += chunk })
    child.on('error', reject)
    child.on('close', status => resolve({ status, stdout, stderr }))
  })
  const success = async (...args: string[]) => {
    const result = await run(...args)
    assert.equal(result.status, 0, result.stderr)
    assert.equal(handlerError, undefined)
    return JSON.parse(result.stdout).view.routineWindow
  }

  const all = await success('view')
  assert.deepEqual(all, { id: null, op: 'view', status: 'read-only', view: 'all', groups: [
    { ref: 'routine-group-daily', group: 'daily', expanded: false },
    { ref: 'routine-group-weekly', group: 'weekly', expanded: false },
  ] })
  const week = await success('view', 'week')
  assert.deepEqual(week, { id: 'week', op: 'view', status: 'read-only', view: 'week', groups: [] })
  assert.equal(useRoutines.getState().view, 'week')
  assert.equal(viewClicks, 1)
  assert.deepEqual(await success('view', 'week'), week, 'repeating the selected view is idempotent')
  assert.equal(viewClicks, 1)
  const returnedToAll = await success('view', 'all')
  assert.equal(returnedToAll.view, 'all')
  assert.equal(useRoutines.getState().view, 'all')
  assert.equal(viewClicks, 2)

  const offeredRef = all.groups.find((group: { group: string }) => group.group === 'weekly')?.ref
  assert.equal(offeredRef, 'routine-group-weekly')
  const expanded = await success('group', offeredRef, 'expand')
  assert.equal(expanded.id, offeredRef)
  assert.equal(expanded.op, 'group-expand')
  assert.deepEqual(expanded.groups, [
    { ref: 'routine-group-daily', group: 'daily', expanded: false },
    { ref: offeredRef, group: 'weekly', expanded: true },
  ])
  assert.equal(useRoutines.getState().groups.weekly, true)
  assert.equal(groupClicks, 1)
  assert.deepEqual(await success('group', offeredRef, 'expand'), expanded, 'repeating disclosure state is idempotent')
  assert.equal(groupClicks, 1)
  const collapsed = await success('group', offeredRef, 'collapse')
  assert.equal(collapsed.groups.find((group: { ref: string }) => group.ref === offeredRef).expanded, false)
  assert.equal(useRoutines.getState().groups.weekly, false)
  assert.equal(groupClicks, 2)
  assert.deepEqual(await success('group', offeredRef, 'collapse'), collapsed, 'repeating collapse is idempotent')
  assert.equal(groupClicks, 2)

  covered = true
  const refused = await run('group', offeredRef, 'expand')
  assert.notEqual(refused.status, 0)
  assert.equal(refused.stdout, '')
  assert.equal(useRoutines.getState().groups.weekly, false, 'a covered native disclosure stays unchanged')
  assert.equal(groupClicks, 2)
  assert.equal(handlerError, undefined)
  covered = false

  assert.equal(scheduleCommands, 0, 'view and group handoffs never invoke routine or template commands')
  assert.deepEqual(actions, [
    { kind: 'routine-window', op: 'view', id: null },
    { kind: 'routine-window', op: 'view', id: 'week' },
    { kind: 'routine-window', op: 'view', id: 'week' },
    { kind: 'routine-window', op: 'view', id: 'all' },
    { kind: 'routine-window', op: 'group-expand', id: offeredRef },
    { kind: 'routine-window', op: 'group-expand', id: offeredRef },
    { kind: 'routine-window', op: 'group-collapse', id: offeredRef },
    { kind: 'routine-window', op: 'group-collapse', id: offeredRef },
    { kind: 'routine-window', op: 'group-expand', id: offeredRef },
  ])
})
