import assert from 'node:assert/strict'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import type { StateMessage } from '#shared/protocol/messages.ts'
import type { WidgetsState, WidgetValue } from '#shared/protocol/widgets.ts'
import { checkWidget, commandKey, type CommandWidget } from 'hobkin/src/cli/widget-shapes.mjs'
import * as store from 'hobkin/src/cli/widgets.mjs'
import { HomeWidgets, type WidgetsStore } from '../src/home-widgets.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const MINUTE = 60_000

function writeBoard(root: string, widgets: unknown[]) {
  mkdirSync(join(root, 'widgets'), { recursive: true })
  writeFileSync(join(root, store.BOARD), JSON.stringify({ version: 1, widgets }))
}

/** A command that counts its own runs in a file of its own, so each run prints the next number. */
const counter = (id: string, more: Record<string, unknown> = {}) => ({
  id, kind: 'command', title: id, every: '1m', ...more,
  run: `n=$(cat ${id}.count 2>/dev/null || echo 0); n=$((n + 1)); echo $n > ${id}.count; echo $n`,
})

/** The keeper over a home, with its runs counted, on a clock the test moves. */
function keeper(t: TestContext) {
  const root = temporaryDirectory(t)
  let now = Date.parse('2026-11-28T12:00:00Z')
  const runs: string[] = []
  const counted: WidgetsStore = { ...store, runWidget: (home, widget, options) => (runs.push(widget.id), store.runWidget(home, widget, options)) }
  let changes = 0
  const widgets = new HomeWidgets({ store: counted, root: () => root, onChange: () => (changes += 1), now: () => now })
  const settle = async () => {
    widgets.tick()
    await widgets.idle()
  }
  return { root, runs, widgets, settle, changes: () => changes, later: (ms: number) => (now += ms) }
}

const shows = (state: WidgetsState, id: string) => {
  const body = state.values[id]?.body
  return body?.view === 'stat' ? body.value : body ?? null
}

test('a new Home runs Subscriptions immediately, then every five minutes until the user chooses a different board', async (t) => {
  const root = temporaryDirectory(t)
  let now = Date.now()
  const runs: string[] = []
  const widgets = new HomeWidgets({
    root: () => root, now: () => now, onChange() {},
    store: {
      ...store,
      async runWidget(_home, widget) {
        runs.push(widget.run)
        return { id: widget.id, key: commandKey(widget.run), at: new Date(now).toISOString(), ms: 1, error: null,
          body: { view: 'gauges', columns: [{ label: '7 days' }], rows: [{ label: 'OpenAI', cells: [{ value: 92, max: 100 }] }] } }
      },
    },
  })
  const tick = async () => { widgets.tick(); await widgets.idle() }
  await tick()
  assert.equal(widgets.state.values.plans?.body?.view, 'gauges')
  now += 5 * MINUTE - 1
  await tick()
  assert.deepEqual(runs, ['hobkin usage --widget'])
  now++
  await tick()
  assert.deepEqual(runs, ['hobkin usage --widget', 'hobkin usage --widget'])
  writeBoard(root, [{ kind: 'today' }])
  now += 5 * MINUTE
  await tick()
  assert.deepEqual(widgets.state.widgets.map(widget => widget.id), ['today'])
  assert.equal(runs.length, 2)
})

test('the host runs a command widget on its schedule and tells the window', async (t) => {
  const { root, runs, widgets, settle, changes, later } = keeper(t)
  assert.deepEqual(widgets.state.widgets.map(({ id }) => id), ['stage', 'today', 'needs', 'yolo', 'problems', 'week', 'projects'], 'before a board, Hobkin\'s own sections')
  writeBoard(root, [{ id: 'stage', kind: 'stage' }, counter('count'), { id: 'clock', kind: 'clock' }])

  await settle()
  assert.deepEqual(runs, ['count'], 'a widget that never ran runs at once; a clock runs nothing')
  assert.equal(shows(widgets.state, 'count'), '1')
  assert.equal(widgets.state.values.count!.error, null)
  assert.ok(changes() >= 2, 'the window hears of the run and of its result')

  later(30_000)
  await settle()
  assert.equal(runs.length, 1, 'not again before its every has passed')
  later(31_000)
  await settle()
  assert.deepEqual([runs.length, shows(widgets.state, 'count')], [2, '2'])

  // A changed command runs at once, and nothing the old one printed shows under it.
  writeBoard(root, [{ ...counter('count'), run: 'echo nope >&2; exit 1' }])
  await settle()
  assert.equal(runs.length, 3)
  assert.deepEqual([widgets.state.values.count!.error, widgets.state.values.count!.body], ['nope', null])
  later(MINUTE + 1)
  await settle()
  assert.equal(runs.length, 4, 'one that failed is tried again')

  // At most three run at once on their schedules.
  writeBoard(root, ['a', 'b', 'c', 'd', 'e'].map((id) => ({ id, kind: 'command', title: id, run: 'sleep 0.3; echo 1' })))
  widgets.tick()
  assert.deepEqual(widgets.state.running, ['a', 'b', 'c'])
  await widgets.idle()
  await settle()
  assert.deepEqual(Object.keys(widgets.state.values).toSorted(), ['a', 'b', 'c', 'd', 'e'])
  assert.deepEqual(widgets.state.running, [])
})

test('a board with a problem is told to the window with what still shows', (t) => {
  const { root, widgets } = keeper(t)
  writeBoard(root, [{ id: 'stage', kind: 'stage' }, { id: 'odd', kind: 'clock', zone: 'Nowhere/Land' }])
  widgets.tick()
  assert.deepEqual(widgets.state.widgets.map(({ id }) => id), ['stage'])
  assert.match(widgets.state.problem ?? '', /Widget "odd" was left out/)
})

/** The widgets as the window holds them: the last state message that carried them. */
const heldWidgets = (client: Client): WidgetsState | undefined =>
  client.received.filter((message): message is StateMessage => message.type === 'state' && message.widgets !== undefined).at(-1)?.widgets

test('Refresh runs a widget now and a refresh from a shell reaches the window', async (t) => {
  const host = await hostFor(t)
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  assert.deepEqual(heldWidgets(client)?.widgets.map(({ id }) => id).slice(0, 3), ['stage', 'today', 'needs'], 'a scripted host does not read personal subscriptions')

  writeBoard(host.root, [counter('count', { every: '1d' }), { id: 'mac', kind: 'computer' }])
  const shown = (value: string) => client.until(() => heldWidgets(client)?.values.count?.body?.view === 'stat' && shows(heldWidgets(client)!, 'count') === value, `the widget showing ${value}`)
  await shown('1')

  const refreshed = await client.run<WidgetValue>('widgets.refresh', { id: 'count' })
  assert.deepEqual(refreshed.body, { view: 'stat', value: '2' })
  await shown('2')

  // `hobkin widgets refresh` from a shell writes the same result file the host follows.
  const widget = checkWidget(counter('count', { every: '1d' })) as CommandWidget
  store.keepResult(host.root, await store.runWidget(host.root, widget))
  await shown('3')

  for (const [args, why] of [[{ id: 'mac' }, /keeps itself fresh/], [{ id: 'gone' }, /no widget "gone"/]] as const) {
    const result = await client.command('widgets.refresh', args)
    assert.equal(result.ok, false)
    if (!result.ok) assert.match(result.error.message, why)
  }
})

test('manual widget refresh passes HOBKIN_WIDGET_REFRESH=1 while scheduled ticks do not', async (t) => {
  const root = temporaryDirectory(t)
  const freshFlags: boolean[] = []
  const tracked: WidgetsStore = {
    ...store,
    runWidget: (home, widget, options) => {
      freshFlags.push(options?.fresh === true)
      return store.runWidget(home, widget, options)
    },
  }
  const widgets = new HomeWidgets({ store: tracked, root: () => root, onChange: () => {} })
  writeBoard(root, [{ id: 'flag', kind: 'command', title: 'Flag', every: '1h', run: 'echo "${HOBKIN_WIDGET_REFRESH:-0}"' }])

  widgets.tick()
  await widgets.idle()
  assert.deepEqual(freshFlags, [false])
  assert.equal(shows(widgets.state, 'flag'), '0')

  const refreshed = await widgets.refresh('flag')
  assert.deepEqual(freshFlags, [false, true])
  assert.equal(refreshed.body?.view === 'stat' ? refreshed.body.value : null, '1')
})

test('ticks pause when no window wants updates and failed commands back off exponentially without shortening below every', async (t) => {
  const root = temporaryDirectory(t)
  let now = Date.parse('2026-11-28T12:00:00Z')
  let connected = false
  let shouldFail = true
  const runs: string[] = []
  const widgets = new HomeWidgets({
    root: () => root,
    now: () => now,
    onChange: () => {},
    wanted: () => connected,
    store: {
      ...store,
      async runWidget(_home, widget) {
        runs.push(widget.id)
        return {
          id: widget.id,
          key: commandKey(widget.run),
          at: new Date(now).toISOString(),
          ms: 1,
          body: shouldFail ? null : { view: 'stat', value: 'ok' },
          error: shouldFail ? 'upstream 503' : null,
        }
      },
    },
  })
  const settle = async () => {
    widgets.tick()
    await widgets.idle()
  }

  writeBoard(root, [
    { id: 'fast', kind: 'command', title: 'Fast', every: '1m', run: 'echo 1' },
    { id: 'hourly', kind: 'command', title: 'Hourly', every: '1h', run: 'echo 2' },
  ])

  // Zero connected windows: ticks do nothing at all.
  await settle()
  assert.deepEqual(runs, [])

  // Window connects: initial runs fire once.
  connected = true
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly'])

  // Failure 1 on fast (1m): backoff = max(1m, 1m) * 2^0 = 1m. Failure 1 on hourly (1h): backoff = 1h (never shortened to 5m!).
  now += 59_000
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly'])

  now += 2_000 // +61s total
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast'])

  // Failure 2 on fast: backoff doubles to 2m.
  now += MINUTE + 5_000
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast'], 'waits 2m after second consecutive failure')
  now += MINUTE
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast', 'fast'])

  // Failure 3 on fast: backoff doubles to 4m, and hourly still waits its full 60m.
  now += 3 * MINUTE
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast', 'fast'], 'hourly was not shortened to 5m and fast waits 4m')

  // Window disconnects again: ticks pause even after backoff expires.
  connected = false
  now += 2 * 60 * MINUTE
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast', 'fast'])

  // Reconnect and recover: backoff resets back to every (1m).
  connected = true
  shouldFail = false
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast', 'fast', 'fast', 'hourly'])
  now += MINUTE + 1
  await settle()
  assert.deepEqual(runs, ['fast', 'hourly', 'fast', 'fast', 'fast', 'hourly', 'fast'])
})
