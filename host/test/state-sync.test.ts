import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scheduleDefinition } from 'hobkin/src/cli/checks.mjs'
import { reportSnapshot } from 'hobkin/src/cli/reports.mjs'
import type { CanvasState } from '#shared/protocol/canvas.ts'
import { applyMessageOps, diffMessages } from '#shared/protocol/message-ops.ts'
import type { StateMessage } from '#shared/protocol/messages.ts'
import type { ChatMessage, RunTelemetry } from '#shared/protocol/snapshot.ts'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { HomeOwner } from '../src/owner.ts'
import { StateSync, type HostFacts } from '../src/state-sync.ts'
import { afterTest, Client, hostFor } from './support.ts'

import { DARK_PALETTE } from '../../ui/src/features/settings/rules.ts'
import { applyHostMessage, initialHostState } from '../../ui/src/lib/host/state.ts'

const message = (id: string, content = id): ChatMessage => ({ id, role: 'assistant', content })
const list = (ids: string) => ids.split('').map((id) => message(id))

test('the steps between two conversations rebuild the second from the first', () => {
  const cases: [string, string][] = [
    ['', 'abc'],
    ['abc', 'abcd'],
    ['abc', 'bcd'],
    ['ad', 'abcd'],
    ['abcd', 'ad'],
    ['abc', 'xabcyz'],
    ['abc', 'xyz'],
    ['abc', ''],
    ['abc', 'cba'],
    ['abcdef', 'bxdyfz'],
  ]
  for (const [before, after] of cases) {
    assert.deepEqual(applyMessageOps(list(before), diffMessages(list(before), list(after))), list(after), `${before} to ${after}`)
  }

  // Any two lists, including ones that share nothing or reorder what they share.
  let seed = 7
  const random = (below: number) => (seed = (seed * 1103515245 + 12345) % 2147483648) % below
  const anyList = () => [...'abcdefgh'].filter(() => random(2)).sort(() => random(3) - 1).map((id) => message(id, `${id}${random(2)}`))
  for (let round = 0; round < 500; round += 1) {
    const before = anyList()
    const after = anyList()
    assert.deepEqual(applyMessageOps(before, diffMessages(before, after)), after)
  }
})

test('a reopened conversation hydrates image-only messages as well as text and images', () => {
  const picture: ChatMessage = { id: 'picture', role: 'user', content: '', images: 2 }
  const screenshots: ChatMessage = { id: 'screenshots', role: 'user', content: 'Look at these', images: 2 }
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: { messages: [picture, screenshots, message('blank', ' ')] } }
  const sync = new StateSync(facts)
  sync.update(facts)
  const hydrated = applyHostMessage(initialHostState, sync.full())
  assert.deepEqual(hydrated.messages, [picture, screenshots])
  assert.deepEqual(sync.shown(), [picture.id, screenshots.id])
})

test('appearance travels on changes and resets, and older hosts clear the wire slice', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }
  const sync = new StateSync(facts)
  const appearance = { id: 10, name: 'Night', palette: DARK_PALETTE }
  const update = sync.update({ ...facts, appearance })!
  assert.deepEqual(update.appearance, appearance)
  assert.equal(sync.update({ ...facts, appearance: structuredClone(appearance) }), null)
  assert.deepEqual(sync.full().appearance, appearance, 'a reconnect receives the latest request')
  const held = applyHostMessage(initialHostState, sync.full())
  assert.deepEqual(held.appearance, appearance)
  assert.deepEqual(applyHostMessage(held, { type: 'state', rev: 12 }).appearance, appearance)
  assert.equal(applyHostMessage(held, { type: 'state', rev: 13, reset: true }).appearance, null)
  assert.equal(sync.update({ ...facts, appearance: null })!.appearance, null)
  assert.equal(sync.full().appearance, null)
})

test('the kept themes travel whole on changes and resets, and stay while a built-in theme shows', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }
  const sync = new StateSync(facts)
  const night = { id: '0000000a', name: 'Night', asked: null, palette: DARK_PALETTE, at: '2026-11-13T12:00:00.000Z' }
  const themes = { themes: [night], worn: night.id, showing: true }
  assert.deepEqual(sync.update({ ...facts, themes })!.themes, themes)
  assert.equal(sync.update({ ...facts, themes: structuredClone(themes) }), null, 'the same list is not sent again')
  const held = applyHostMessage(initialHostState, sync.full())
  assert.deepEqual(held.themes, themes, 'a reconnect receives the list')
  const builtIn = { ...themes, showing: false }
  const shown = applyHostMessage(held, sync.update({ ...facts, appearance: { id: 11, name: null, palette: DARK_PALETTE, use: 'light' }, themes: builtIn })!)
  assert.deepEqual(shown.themes, builtIn)
  assert.deepEqual(applyHostMessage(shown, { type: 'state', rev: 20 }).themes, builtIn, 'a message without the list keeps it')
  assert.equal(applyHostMessage(shown, { type: 'state', rev: 21, reset: true }).themes, null, 'a host from before the list leaves none')
})

test('parent telemetry travels whole on full, changes, unset and owner reset', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const telemetry: RunTelemetry = {
    schemaVersion: 1, connection: 'connected', stale: false, asOf: null,
    scope: 'own-parent', helpers: 'unavailable', runs: [],
    retention: { maxRuns: 100, eventMonthFiles: 2, eventTailBytesPerFile: 262144,
      eventReadState: 'available', eventTailTruncated: false, history: 'bounded' },
  }
  const sync = new StateSync(facts)
  const snapshot = { busy: false, telemetry }
  assert.deepEqual(sync.update({ ...facts, snapshot })!.set, snapshot)
  assert.deepEqual(sync.full().set?.telemetry, telemetry)
  assert.equal(sync.update({ ...facts, snapshot: structuredClone(snapshot) }), null)
  const offline: RunTelemetry = { ...telemetry, connection: 'offline', stale: true, asOf: '2026-11-11T12:00:00.000Z' }
  assert.deepEqual(sync.update({ ...facts, snapshot: { busy: false, telemetry: offline } })!.set, { telemetry: offline })
  const held = applyHostMessage(initialHostState, sync.full())
  assert.deepEqual(held.snapshot.telemetry, offline)
  const removed = sync.update({ ...facts, snapshot: { busy: false } })!
  assert.deepEqual(removed.unset, ['telemetry'])
  assert.equal(applyHostMessage(held, removed).snapshot.telemetry, undefined)
  assert.equal(sync.full().set?.telemetry, undefined)
  sync.update({ ...facts, snapshot })
  const reset = sync.update({ ...facts, owner: { state: 'failed', message: 'fake owner changed' }, snapshot: { busy: false } })!
  assert.equal(reset.reset, true)
  assert.equal(applyHostMessage(held, reset).snapshot.telemetry, undefined)
})

test('a reply appended to a long conversation travels alone', () => {
  const history = Array.from({ length: 100 }, (_, index) => message(`m${index}`))
  const next = [...history.slice(1), message('reply')]

  assert.deepEqual(diffMessages(history, next), [
    { op: 'remove', ids: ['m0'] },
    { op: 'append', messages: [message('reply')] },
  ])
  assert.deepEqual(diffMessages(history, history), [])
  assert.deepEqual(diffMessages(list('abc'), [message('a'), message('b', 'changed'), message('c')]), [{ op: 'update', id: 'b', message: message('b', 'changed') }])
})

test('only the keys that changed are sent, and a new owner starts over', () => {
  const live = { state: 'live', limits: { images: 4, imageBytes: 67108864 } } as const
  const signIn = { status: 'signed-in' } as const
  const sync = new StateSync({ owner: { state: 'opening' }, signIn, models: null })
  const base = { busy: false, doing: null, runs: [], config: { launcher: 'secret' }, savedAt: '1', presentation: { hiddenMessageIds: ['hidden'] } }

  const first = sync.update({ owner: live, signIn, models: null, snapshot: { ...base, messages: [message('a'), message('hidden'), message('blank', ' ')] } }) as StateMessage
  assert.equal(first.reset, true)
  assert.deepEqual(first.set, { busy: false, doing: null, runs: [] })
  assert.deepEqual(first.messages, [{ op: 'reset', messages: [message('a')] }], 'cleared and blank messages stay out')
  assert.deepEqual(first.owner, live)

  // A refresh that changed nothing the UI reads sends nothing.
  assert.equal(sync.update({ owner: live, signIn, models: null, snapshot: { ...base, savedAt: '2', messages: [message('a'), message('hidden')] } }), null)

  const second = sync.update({ owner: live, signIn, models: null, snapshot: { ...base, busy: true, doing: 'writing', messages: [message('a'), message('b')] } }) as StateMessage
  assert.deepEqual(second, { type: 'state', rev: 2, set: { busy: true, doing: 'writing' }, messages: [{ op: 'append', messages: [message('b')] }] })

  const { runs: _runs, ...withoutRuns } = base
  assert.deepEqual((sync.update({ owner: live, signIn, models: null, snapshot: { ...withoutRuns, busy: true, doing: 'writing', messages: [message('a'), message('b')] } }) as StateMessage).unset, ['runs'])

  // A UI that connects now gets all of it in one message.
  const full = sync.full()
  assert.equal(full.reset, true)
  assert.deepEqual(full.set, { busy: true, doing: 'writing' })
  assert.deepEqual(full.messages, [{ op: 'reset', messages: [message('a'), message('b')] }])
  assert.equal('models' in full, false, 'no models slice before Pi has said')

  // The models slice travels whole, only when some of it changed.
  const models = { providers: [{ id: 'openai', name: 'OpenAI', connected: true }], models: [] }
  const snapshot = { ...withoutRuns, busy: true, doing: 'writing', messages: [message('a'), message('b')] }
  assert.deepEqual((sync.update({ owner: live, signIn, models, snapshot }) as StateMessage).models, models)
  assert.equal(sync.update({ owner: live, signIn, models: structuredClone(models), snapshot }), null)
  assert.deepEqual(sync.full().models, models)
})

test('the other hobkins canvases travel whole, on a change and with every reset', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }
  const sync = new StateSync(facts)
  assert.equal(sync.full().canvases, undefined)
  const canvases = { a1b2c3d4: { open: true, url: 'http://127.0.0.1:1/canvas/k?r=1', title: 'Sketch', kind: 'drawing' as const, revision: 1 } }
  assert.deepEqual(sync.update({ ...facts, canvases })!.canvases, canvases)
  assert.equal(sync.update({ ...facts, canvases: structuredClone(canvases) }), null)
  assert.deepEqual(sync.full().canvases, canvases)
  const closed = { a1b2c3d4: { open: false, url: null, title: null } }
  assert.deepEqual(sync.update({ ...facts, canvases: closed })!.canvases, closed)
  assert.deepEqual(sync.update({ ...facts, owner: { state: 'failed', message: 'fake owner changed' } })!.canvases, closed)
})

/** A value that counts each time it is serialized. It serializes as `value`. */
const watched = <T extends object>(value: T, count: { reads: number }): T => ({
  ...value,
  toJSON: () => {
    count.reads += 1
    return value
  },
})
const canvasOf = (revision: number): CanvasState => ({ open: true, url: 'http://127.0.0.1:1/canvas/k?r=1', title: 'Sketch', kind: 'drawing', revision })

test('kept messages that are the same objects are not serialized again, and a changed one is updated', () => {
  const count = { reads: 0 }
  const kept = ['a', 'b', 'c'].map((id) => watched(message(id), count))
  assert.deepEqual(diffMessages(kept, [...kept, message('d')]), [{ op: 'append', messages: [message('d')] }])
  assert.equal(count.reads, 0)
  assert.deepEqual(diffMessages(kept, [kept[0]!, message('b', 'changed'), kept[2]!]), [{ op: 'update', id: 'b', message: message('b', 'changed') }])
  assert.equal(count.reads, 1, 'only the old copy of the changed message')
})

test('a host fact that is the same object is not serialized again, and only a changed one is sent', () => {
  const facts = { owner: { state: 'failed', message: 'fake owner' } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }
  const integrations = { path: null, servers: [], problems: [], checking: false, checkedAt: null, error: null }
  const appearance = { id: 10, name: 'Night', palette: DARK_PALETTE }
  // Each fact with a value and a changed one. The owner keeps its state, because a new state starts over.
  const cases: [Exclude<keyof HostFacts, 'snapshot'>, object, object][] = [
    ['owner', { state: 'failed', message: 'first' }, { state: 'failed', message: 'second' }],
    ['signIn', { status: 'signed-in' }, { status: 'signed-out' }],
    ['models', { providers: [{ id: 'openai', name: 'OpenAI', connected: true }], models: [] }, { providers: [], models: [] }],
    ['integrations', integrations, { ...integrations, checking: true }],
    ['work', { enabled: true, queue: [] }, { enabled: false, queue: [] }],
    ['canvas', canvasOf(1), canvasOf(2)],
    ['canvases', { a1b2c3d4: canvasOf(1) }, { a1b2c3d4: canvasOf(2) }],
    ['nudge', { id: 1, action: { kind: 'back' } }, { id: 2, action: { kind: 'back' } }],
    ['appearance', appearance, { ...appearance, id: 11 }],
  ]
  for (const [fact, value, changed] of cases) {
    const sync = new StateSync(facts)
    const count = { reads: 0 }
    const same = watched(value, count)
    assert.ok(sync.update({ ...facts, [fact]: same } as HostFacts)?.[fact], `${fact}: a new value is sent`)
    count.reads = 0
    assert.equal(sync.update({ ...facts, [fact]: same } as HostFacts), null, `${fact}: the same object sends nothing`)
    assert.equal(count.reads, 0, `${fact}: the same object is not serialized again`)
    assert.equal(sync.update({ ...facts, [fact]: watched(structuredClone(value), count) } as HostFacts), null, `${fact}: an equal new object sends nothing`)
    assert.equal(count.reads, 1, `${fact}: only the new object is serialized`)
    assert.deepEqual(sync.update({ ...facts, [fact]: changed } as HostFacts)?.[fact], changed, `${fact}: a changed value is sent`)
  }

  // The first comparison is with what the host opened with.
  const opened = new StateSync({ ...facts, canvas: canvasOf(1) })
  assert.equal(opened.update({ ...facts, canvas: canvasOf(1) }), null)
})

test('a snapshot key that is the same object is not serialized again, and a changed key is sent', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => 0 })
  const count = { reads: 0 }
  const usage = watched({ usd: 1, pending: 0 }, count)
  const snapshot = { busy: false, usage, runs: [] }
  assert.deepEqual(sync.update({ ...facts, snapshot })?.set, snapshot)
  count.reads = 0
  // An activity-only refresh: a new snapshot that keeps every other value as the same object.
  assert.deepEqual(sync.update({ ...facts, snapshot: { ...snapshot, busy: true } }), { type: 'state', rev: 2, set: { busy: true } })
  assert.equal(count.reads, 0, 'the kept value is not serialized again')
  assert.equal(sync.update({ ...facts, snapshot: { ...snapshot, busy: true, usage: watched({ usd: 1, pending: 0 }, count) } }), null, 'an equal new value sends nothing')
  const changed = { usd: 2, pending: 0 }
  assert.deepEqual(sync.update({ ...facts, snapshot: { ...snapshot, busy: true, usage: changed } })?.set, { usage: changed })
})

test('activity keeps the filtered reports and their encoding even across a full check', () => {
  let now = 0
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => now })
  const count = { reads: 0 }
  const original = { id: 'one', body: 'Found a change', details: { read: false } }
  const reports = reportSnapshot([watched(original, count), { id: 'two', body: 'Nothing new.' }])
  sync.update({ ...facts, snapshot: { reports } })
  const shown = sync.full().set?.reports
  assert.deepEqual(shown, [reports[0]])
  assert.ok('details' in reports[0]! && Object.isFrozen(reports[0].details))
  assert.ok(!Object.isFrozen(original.details), 'publishing must not freeze the source')
  count.reads = 0
  now = 1000
  assert.deepEqual(sync.update({ ...facts, snapshot: { reports, busy: true } })?.set, { busy: true })
  assert.equal(sync.full().set?.reports, shown)
  assert.equal(count.reads, 0)
  const changed = reportSnapshot([{ id: 'two', body: 'Now visible' }])
  assert.deepEqual(sync.update({ ...facts, snapshot: { reports: changed } })?.set, { reports: changed })
})

test('even shallow-frozen report lists reflect edits to their mutable rows immediately', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => 0 })
  const row = { id: 'one', body: 'Nothing new.' }
  const reports = [row]
  Object.freeze(reports)
  assert.deepEqual(sync.update({ ...facts, snapshot: { reports } })?.set, { reports: [] })
  row.body = 'Found a change'
  assert.deepEqual(sync.update({ ...facts, snapshot: { reports } })?.set, { reports })
  row.body = 'Nothing new.'
  assert.deepEqual(sync.update({ ...facts, snapshot: { reports } })?.set, { reports: [] })
})

test('a value edited in place is sent with the first update a second after the last full check', () => {
  let now = 0
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => now })
  const usage = { usd: 1 }
  // A routine's row is worked out from it, so the full check works the row out again.
  const routine = { id: 'daily.test', path: '/fake/routines/daily/test.md', prompt: 'Check' }
  const snapshot = { usage, schedules: [routine] }
  const row = () => ({ ...routine, expectedDefinition: scheduleDefinition(routine) })
  assert.deepEqual(sync.update({ ...facts, snapshot })?.set, { usage: { usd: 1 }, schedules: [row()] })
  usage.usd = 2
  routine.prompt = 'Check again'
  now = 999
  assert.equal(sync.update({ ...facts, snapshot }), null, 'not before the full check')
  now = 1000
  assert.deepEqual(sync.update({ ...facts, snapshot })?.set, { usage: { usd: 2 }, schedules: [row()] })
  usage.usd = 3
  now = 1999
  assert.equal(sync.update({ ...facts, snapshot }), null, 'the next full check is a second after this one')
  now = 2000
  assert.deepEqual(sync.update({ ...facts, snapshot })?.set, { usage: { usd: 3 } })
})

test('a reconnect and a new owner state still get every key and fact', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => 0 })
  const canvas = canvasOf(1)
  const appearance = { id: 10, name: 'Night', palette: DARK_PALETTE }
  const snapshot = { busy: false, usage: { usd: 1 }, runs: [] }
  sync.update({ ...facts, canvas, appearance, snapshot })
  sync.update({ ...facts, canvas, appearance, snapshot: { ...snapshot, busy: true } })

  const full = sync.full()
  assert.deepEqual(full.set, { ...snapshot, busy: true })
  assert.deepEqual([full.canvas, full.appearance], [canvas, appearance])

  const live = { state: 'live', limits: { images: 4, imageBytes: 67108864 } } as const
  const reset = sync.update({ ...facts, owner: live, canvas, appearance, snapshot: { ...snapshot, busy: true } })!
  assert.equal(reset.reset, true)
  assert.deepEqual(reset.set, { ...snapshot, busy: true }, 'the keys that did not change travel too')
  assert.deepEqual([reset.owner, reset.canvas, reset.appearance], [live, canvas, appearance])
})

test('the same schedule list keeps its rows between full checks, and a new list gets new rows', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => 0 })
  const definition = { id: 'daily.test', path: '/fake/routines/daily/test.md', prompt: 'Check' }
  const schedules = [{ ...definition, nextRun: { state: 'scheduled', at: null } }]
  sync.update({ ...facts, snapshot: { busy: false, schedules } })
  const rows = sync.full().set?.schedules as unknown[]
  assert.deepEqual(rows, [{ ...schedules[0], expectedDefinition: scheduleDefinition(definition) }])

  assert.deepEqual(sync.update({ ...facts, snapshot: { busy: true, schedules } })?.set, { busy: true })
  assert.equal(sync.full().set?.schedules, rows, 'the same list gives the same rows')
  assert.equal(sync.update({ ...facts, snapshot: { busy: true, schedules: structuredClone(schedules) } }), null, 'equal rows send nothing')
  const again = sync.full().set?.schedules as unknown[]
  assert.notEqual(again, rows, 'a new list gives new rows')
  assert.notEqual(again[0], rows[0])
  assert.deepEqual(again, rows)
})

test("the stop controls keep their object while hobkin's and the app's stay the same, so a publish does not encode them again", () => {
  const owner = new HomeOwner({ root: '/isolated/home', live: false, real: false, onChange() {}, onSessionEvent() {} })
  const control = { kind: 'run' as const, runId: 'run', parentId: null, rootId: 'run', label: 'Fix login', canStop: true, canForce: true }
  const app = { snapshot: { connection: 'connected', busy: false, stopControls: { targets: [control] } } } as unknown as HobkinApplication
  const publish = (snapshot: HobkinApplication['snapshot']) => {
    app.snapshot = owner.snapshot = snapshot
    return owner.wireSnapshot()!.stopControls
  }
  owner.app = app
  const first = publish(app.snapshot)
  const { home, epoch } = owner.captureExecution()!
  assert.deepEqual(first, { home, epoch, targets: [control] })
  // An activity publish: a new snapshot that keeps hobkin's stop controls.
  assert.equal(publish({ ...app.snapshot, busy: true }), first)

  assert.deepEqual(publish({ ...app.snapshot, stopControls: { targets: [] } }), { home, epoch, targets: [] }, 'a refresh with other controls')
  owner.app = { ...app, snapshot: app.snapshot } as HobkinApplication
  const next = publish({ ...app.snapshot })
  assert.notEqual(next?.epoch, epoch, 'another app is another epoch')
})

test('a broadcast encodes its message once for every window connected', async (t) => {
  const host = await hostFor(t)
  const windows = await Promise.all([Client.connect(host), Client.connect(host)])
  afterTest(t, () => windows.forEach((window) => window.close()))
  await Promise.all(windows.map((window) => window.live()))
  const statesOf = (window: Client) => window.received.filter((message) => message.type === 'state').length
  const before = windows.map(statesOf)
  const encode = t.mock.method(JSON, 'stringify')
  await windows[0]!.run('view.back')
  await Promise.all(windows.map((window) => window.until(() => window.received.some((message) => message.type === 'state' && message.nudge), 'the nudge')))
  encode.mock.restore()

  // hobkin may publish something else meanwhile. Each state message is encoded once, however many windows get it,
  // so the encodings are no more than the messages one window got, and not one per window.
  const encoded = encode.mock.calls.filter(({ arguments: [value] }) => (value as { type?: string } | null)?.type === 'state').length
  const got = Math.max(...windows.map((window, index) => statesOf(window) - before[index]!))
  assert.ok(encoded >= 1 && encoded <= got, `${encoded} encodings for ${got} messages to each of two windows`)
})

test('hobkin\'s work status reaches the window as its projects alone, so a running agent\'s token count sends nothing', () => {
  const facts = { owner: { state: 'opening' } as const, signIn: { status: 'unknown' } as const, models: null }
  const sync = new StateSync(facts, { now: () => 0 })
  const project = { slug: 'api', name: 'API', path: '/fake/api', state: 'chosen', priority: 'P1', open: 2, prs: 1, branches: 0, left: 0, summary: 'A long summary.', nextLookAt: null, models: [] }
  const status = (tokens: number, open = 2) => ({ enabled: true, running: [{ id: 'run', tokens }], plan: [{ key: 'item:api:abc', title: 'Fix it' }], projects: [{ ...project, open }] })
  const shown = { projects: [{ slug: 'api', name: 'API', path: '/fake/api', state: 'chosen', priority: 'P1', open: 2, prs: 1, branches: 0, left: 0 }] }

  assert.deepEqual(sync.update({ ...facts, snapshot: { busy: false, work: status(100) } })?.set, { busy: false, work: shown })
  assert.equal(sync.update({ ...facts, snapshot: { busy: false, work: status(200) } }), null, 'the Work screen gets the rest as its own slice')
  assert.deepEqual(sync.update({ ...facts, snapshot: { busy: false, work: status(300, 3) } })?.set, { work: { projects: [{ ...shown.projects[0], open: 3 }] } })
  assert.deepEqual(sync.full().set?.work, { projects: [{ ...shown.projects[0], open: 3 }] })
})

test('GitHub publication and window retention agree across full, equal and changed observations', () => {
  const facts = { owner: { state: 'live', limits: { images: 1, imageBytes: 1 } } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }
  const first = { connection: 'connected', login: 'sample', issues: [] }
  const second = { ...first, issues: [{ number: 1 }] }
  const sync = new StateSync({ ...facts, slices: { github: first } })
  const full = sync.full()
  const held = applyHostMessage(initialHostState, full)
  assert.deepEqual(held.slices.github, first)
  assert.equal(sync.update({ ...facts, slices: { github: { ...first } } }), null)
  const changed = sync.update({ ...facts, slices: { github: second } })!
  assert.deepEqual(changed.slices?.github, second)
  const updated = applyHostMessage(held, changed)
  assert.deepEqual(updated.slices.github, second)
  const reset = new StateSync(facts).full()
  const absent = applyHostMessage(updated, reset)
  assert.equal(absent.slices.github, undefined)
  assert.throws(() => assert.equal(updated.slices.github, undefined), 'a retained observation after an absent reset is incompatible')
})

test("an integration's slice is sent whole when it differs and with every reset, and an equal one sends nothing", () => {
  const facts = { owner: { state: 'live', limits: { images: 1, imageBytes: 1 } } as const, signIn: { status: 'unknown' } as const, models: null, snapshot: null }
  const sync = new StateSync({ ...facts, slices: { echo: { said: 0 }, other: { n: 1 } } })
  assert.deepEqual(sync.full().slices, { echo: { said: 0 }, other: { n: 1 } }, 'a reconnect receives each one')
  assert.equal(sync.update({ ...facts, slices: { echo: { said: 0 }, other: { n: 1 } } }), null, 'equal new objects send nothing')
  const same = { n: 1 }
  assert.deepEqual(sync.update({ ...facts, slices: { echo: { said: 1 }, other: same } })?.slices, { echo: { said: 1 } }, 'only the one that differs, whole')
  assert.equal(sync.update({ ...facts, slices: { echo: { said: 1 }, other: same } }), null)
  assert.deepEqual(sync.update({ ...facts, owner: { state: 'failed', message: 'x' }, slices: { echo: { said: 1 }, other: same } })?.slices, { echo: { said: 1 }, other: { n: 1 } }, 'every one with a reset')
  assert.equal('slices' in new StateSync(facts).full(), false, 'a host that runs none sends none')
  assert.equal(new StateSync(facts).update(facts), null)
})

test('StateSync hides pre-clear notices and exposes chatClearedAt across live clear and restart', () => {
  const facts = { owner: { state: 'live', limits: { images: 1, imageBytes: 1 } } as const, signIn: { status: 'signed-in' } as const, models: null }
  const tOld = Date.parse('2026-12-24T08:41:00.000Z')
  const tClear = Date.parse('2026-12-24T19:55:00.000Z')
  const tNew = Date.parse('2026-12-24T20:00:00.000Z')
  const briefNotice: ChatMessage = { id: 'notice:brief:2026-12-24T06:00:00.000Z', role: 'notice', tone: 'useful', content: "It's been a while.", at: new Date(tOld).toISOString() }
  const cacheNotice: ChatMessage = { id: 'notice:sess:cache-miss:1', role: 'notice', tone: 'quiet', content: 'Cache miss: 10,000 tokens re-billed.', at: new Date(tOld + 60_000).toISOString() }
  const systemNotice: ChatMessage = { id: 'notice:folder:1', role: 'system', content: 'Off default branch.', at: new Date(tOld + 120_000).toISOString() }
  const chatMsg: ChatMessage = { id: 'msg-1', role: 'user', content: 'old message', at: new Date(tClear - 1000).toISOString() }
  const freshMsg: ChatMessage = { id: 'msg-2', role: 'user', content: 'after clear', at: new Date(tClear).toISOString() }
  const freshNotice: ChatMessage = { id: 'notice:sess:cache-miss:2', role: 'notice', tone: 'quiet', content: 'Cache miss: 5,000 tokens re-billed.', at: new Date(tNew).toISOString() }

  const sync = new StateSync(facts)
  sync.update({ ...facts, snapshot: { messages: [chatMsg] } })
  assert.deepEqual(sync.shown(), ['msg-1'])

  // /clear hides shown messages and records clearedAt, even for notices that were not in the visible window yet.
  sync.hide(sync.shown(), tClear)
  assert.equal(sync.clearedAtNow(), tClear)
  const afterClear = sync.update({ ...facts, snapshot: { messages: [briefNotice, cacheNotice, systemNotice, chatMsg, freshMsg, freshNotice] } })!
  assert.equal(afterClear.set?.chatClearedAt, tClear)
  assert.deepEqual(sync.shown(), ['msg-2', 'notice:sess:cache-miss:2'], 're-synthesized notices from before /clear stay hidden while same-ms user messages and newer notices stay visible')
  assert.equal(sync.full().set?.chatClearedAt, tClear)

  // After a restart, presentation.clearedAt restores the watermark in a fresh StateSync.
  const restarted = new StateSync(facts)
  restarted.update({
    ...facts,
    snapshot: {
      presentation: { hiddenMessageIds: ['msg-1'], clearedAt: new Date(tClear).toISOString() },
      messages: [briefNotice, cacheNotice, systemNotice, chatMsg, freshMsg, freshNotice],
    },
  })
  assert.equal(restarted.clearedAtNow(), tClear)
  assert.equal(restarted.full().set?.chatClearedAt, tClear)
  assert.deepEqual(restarted.shown(), ['msg-2', 'notice:sess:cache-miss:2'])
})
