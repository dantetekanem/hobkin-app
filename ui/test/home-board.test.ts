import assert from 'node:assert/strict'
import { after, mock, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SystemMetrics } from '../../shared/protocol/system.ts'
import type { WidgetsState } from '../../shared/protocol/widgets.ts'
import { readViews } from './view-draws.ts'

// The stores Home's tree loads keep timers of their own, which must not keep the test running.
mock.timers.enable({ apis: ['setTimeout', 'setInterval'] })
after(() => mock.timers.reset())

// Hobkin's own sections stand in as one marker each, so the board's order and sizes read from the markup.
const marker = (name: string) => () => createElement('i', { 'data-section': name })
readViews({
  'features/home/Stage.tsx': { Stage: marker('stage'), StatusChips: marker('chips') },
  'features/home/Sections.tsx': Object.fromEntries(['Today', 'Needs', 'Yolo', 'Problems', 'Week', 'Projects'].map((name) => [name, marker(name.toLowerCase())])),
})
const { boardOf, clockFace, computerRows, askAboutWidget, SPAN } = await import('../src/features/home/board.ts')
const { HomeView } = await import('../src/features/home/HomeView.tsx')
const { Body, Command, askHobkin } = await import('../src/features/home/Widgets.tsx')
const { homeModel } = await import('../src/features/home/model.ts')
const { useChat } = await import('../src/features/chat/chat-store.ts')

const NOW = Date.parse('2026-11-28T12:00:00Z')
const model = homeModel({
  now: NOW, live: true, reports: [], read: new Set(), attention: null, waiting: [], question: null, work: null, contributions: [],
  routines: [], agents: [], wins: null, integrations: null, dismissed: new Set(), thoughts: null,
})
const draw = (board: WidgetsState) => renderToStaticMarkup(createElement(HomeView, { model, board }))
/** The size whose classes end a cell's classes, or a half's: the whole width of its column. */
const sizeOf = (cell: string, style: string) => (style.includes('order:') ? 'column' : Object.entries(SPAN).find(([, classes]) => classes && cell.endsWith(classes))?.[0] ?? 'unknown')

/** Each section's marker in the order Home draws them, with the size of the cell it sits in. */
function placed(markup: string): [string, string][] {
  const cells = markup.matchAll(/<div class="([^"]*flex-none[^"]*)"([^>]*)>(?:<div[^>]*>){0,2}<i data-section="(\w+)"/g)
  return [...cells].map(([, cell, style, name]) => [name!, sizeOf(cell!, style!)])
}

test("with no board Home is Hobkin's own sections at their sizes", () => {
  assert.deepEqual(placed(draw(boardOf(null))), [
    ['stage', 'full'], ['today', 'column'], ['needs', 'column'], ['problems', 'column'], ['yolo', 'column'], ['week', 'column'], ['projects', 'full'],
  ], 'the halves stack in two columns, the left one first')
  const at = new Date(NOW).toISOString()
  const markup = draw({
    ...boardOf(null),
    values: {
      plans: {
        id: 'plans', at, bodyAt: at, ms: 1, error: null,
        body: { view: 'gauges', columns: [{ label: '7 days' }], rows: [{ label: 'OpenAI', cells: [{ value: 92, max: 100 }] }] },
      },
    },
  })
  assert.match(markup, /aria-label="OpenAI, 7 days"[^>]*aria-valuenow="92"/)
  assert.match(markup, /data-section="chips"/, 'the chips ride under the stage')
  assert.match(markup, /Ask for a widget/, 'and the end of Home says how to have more')

  const mine: WidgetsState = { ...boardOf(null), widgets: [{ id: 'week', kind: 'week', size: 'third' }, { id: 'stage', kind: 'stage', size: 'full' }] }
  assert.deepEqual(placed(draw(mine)), [['week', 'third'], ['stage', 'full']], 'a board of the user\'s own, in its order and sizes')
  const custom = draw({ ...mine, widgets: [{ id: 'week', kind: 'week', size: '37.5%' }] })
  assert.match(custom, /width:37\.5%/)
})

test('a clock tells the time in its zone', () => {
  const kolkata = clockFace(NOW, { zone: 'Asia/Kolkata' }, 'Europe/Lisbon', 'en-US')
  assert.deepEqual(kolkata, { time: '5:30', period: 'PM', date: 'Sat, Nov 28', place: 'Kolkata', offset: '5 h 30 min ahead' })
  assert.deepEqual(clockFace(NOW, { zone: 'Asia/Tokyo', title: 'Tokyo office' }, 'America/Sao_Paulo', 'en-GB'), { time: '21:00', period: '', date: 'Sat 28 Nov', place: 'Tokyo office', offset: '12 h ahead' }, 'a 24-hour clock where the language has one')
  assert.deepEqual(clockFace(NOW, {}, 'America/Argentina/Buenos_Aires', 'en-US'), { time: '9:00', period: 'AM', date: 'Sat, Nov 28', place: 'Buenos Aires', offset: null }, 'without a zone, this Mac\'s time')

  const markup = draw({ ...boardOf(null), widgets: [{ id: 'clock', kind: 'clock', size: 'third', zone: 'Asia/Tokyo', title: 'Tokyo' }] })
  assert.match(markup, /aria-label="Tokyo"/)
})

test('the weather illustration follows the latest Open-Meteo reading', () => {
  const drawReading = (label: string, note = 'Open-Meteo') => renderToStaticMarkup(createElement(Body, { body: { view: 'stat', value: '9°', label, note } }))
  for (const [label, sky] of [['Overcast', 'cloud'], ['Rain', 'rain'], ['Snow', 'snow'], ['Clear night', 'moon'], ['Thunderstorm', 'storm']] as const) {
    assert.match(drawReading(label), new RegExp(`data-sky="${sky}"`))
  }
  assert.doesNotMatch(drawReading('Unknown'), /data-sky=/)
  assert.doesNotMatch(drawReading('Clear', 'Build queue'), /data-sky=/)
})

const GB = 1024 ** 3
const metrics = (more: Partial<SystemMetrics> = {}): SystemMetrics => ({
  cpuPercent: 12.4, cpu: { model: 'M4', cores: 10, arch: 'arm64' }, os: 'macOS 26.5', uptimeSeconds: 3 * 86_400, loadAverage: [1, 1, 1],
  memory: { usedBytes: 8 * GB, totalBytes: 16 * GB }, swap: null, battery: { percent: 87, charging: true },
  disk: { usedBytes: 412 * GB, totalBytes: 994 * GB }, host: { node: 'v26', pid: 1, rssBytes: 1, uptimeSeconds: 1 }, ...more,
})

test("this Mac's widget shows CPU, memory, disk and battery", () => {
  assert.deepEqual(computerRows(metrics()).map(({ label, note, tone }) => [label, note, tone]), [
    ['CPU', '12%', undefined], ['Memory', '8.0 GB of 16.0 GB', undefined], ['Disk', '412 GB of 994 GB', undefined], ['Battery', '87%, charging', undefined],
  ])
  const strained = computerRows(metrics({ cpuPercent: 93, disk: { usedBytes: 990 * GB, totalBytes: 994 * GB }, battery: { percent: 8, charging: false } }))
  assert.deepEqual(strained.map(({ tone }) => tone), ['warn', undefined, 'bad', 'bad'], 'a busy CPU, a full disk and a flat battery stand out')
  assert.deepEqual(computerRows(metrics({ battery: null, cpuPercent: null })).map(({ label }) => label), ['Memory', 'Disk'], 'what could not be read is left out')

  const markup = renderToStaticMarkup(createElement(Body, { body: { view: 'meters', rows: computerRows(metrics()) } }))
  assert.match(markup, /role="meter" aria-label="Disk" aria-valuemin="0" aria-valuemax="1067299373056" aria-valuenow="442381631488"/)
})

test('a gauges widget draws one line a row, with a bar and its words for each column', () => {
  const columns = [{ label: '5 hours', text: 'left', note: 'resets' }, { label: '7 days', text: 'left' }]
  const rows = [
    { label: 'Claude', cells: [{ value: 5, max: 100, text: '5%', note: 'in 40m', tone: 'bad' as const }, { value: 87, max: 100, text: '87%' }] },
    { label: 'OpenAI', cells: [null, { value: 62, max: 100 }] },
    { label: 'Gemini in Pi', status: 'Limit not reached, status unknown', tone: 'quiet' as const },
    { label: 'Other plan', status: 'Monthly limit reached', tone: 'bad' as const },
  ]
  const markup = renderToStaticMarkup(createElement(Body, { body: { view: 'gauges', columns, rows, note: 'OpenAI as of 12:30.' } }))
  assert.equal(markup.match(/<li/g)?.length, 5, 'the heads and one line a row')
  assert.equal(markup.match(/role="meter"/g)?.length, 3, 'status rows render no fake meter')
  assert.match(markup, /aria-label="Claude, 5 hours"[^>]*aria-valuetext="5% left, resets in 40m"/)
  assert.match(markup, /aria-label="Claude, 7 days"[^>]*aria-valuetext="87% left"/)
  assert.match(markup, /aria-label="OpenAI, 7 days"[^>]*aria-valuetext="62 left"/)
  assert.match(markup, /5 hours: none reported/)
  assert.match(markup, /Gemini in Pi<\/span><span style="grid-column:2 \/ -1" title="Limit not reached, status unknown" class="[^"]*text-muted-foreground[^"]*">Limit not reached, status unknown<\/span>/)
  assert.match(markup, /Other plan<\/span><span style="grid-column:2 \/ -1" title="Monthly limit reached" class="[^"]*text-gauge-bad[^"]*">Monthly limit reached<\/span>/)
  assert.match(markup, /OpenAI as of 12:30\./)

  const staleWidget = { id: 'plans', kind: 'command', size: 'half', title: 'Subscriptions', run: 'hobkin usage --widget', every: '5m' } as const
  const justNow = new Date().toISOString()
  const partialMarkup = renderToStaticMarkup(createElement(Command, {
    widget: staleWidget,
    value: {
      id: 'plans',
      at: justNow,
      ms: 20,
      error: null,
      bodyAt: justNow,
      body: {
        view: 'gauges',
        columns,
        freshness: 'partial',
        rows: [
          { label: 'Claude', cells: [{ value: 87, max: 100, text: '87%' }, { value: 66, max: 100, text: '66%' }] },
          { label: 'OpenAI', stale: 'as of 11:00', cells: [null, { value: 10, max: 100, text: '10%', tone: 'bad' as const }] },
        ],
        note: 'OpenAI stale (as of 11:00).',
      },
    },
    running: false,
  }))
  assert.match(partialMarkup, /partial · a moment ago/, 'partial freshness never claims updated a moment ago')
  assert.doesNotMatch(partialMarkup, /updated a moment ago/)
  assert.match(partialMarkup, /as of 11:00/)
  assert.match(partialMarkup, /aria-valuetext="10% left \(as of 11:00\)"/)
})

test('a failed widget asks Hobkin in the composer', (t) => {
  const widget = { id: 'weather', kind: 'command', size: 'third', title: 'Weather', run: 'bash widgets/scripts/weather.sh', every: '15m' } as const
  const failed = { id: 'weather', at: new Date(NOW).toISOString(), ms: 40, error: 'curl: (6) Could not resolve host', body: { view: 'stat', value: '12°' } as const, bodyAt: new Date(NOW - 600_000).toISOString() }
  const markup = renderToStaticMarkup(createElement(Command, { widget, value: failed, running: false }))
  assert.match(markup, /12°/, 'what it showed last stays')
  assert.match(markup, /The last run failed: curl: \(6\) Could not resolve host/)
  assert.match(markup, /Ask hobkin/)
  assert.match(markup, /aria-label="Refresh Weather"/)

  const words = askAboutWidget(widget.title, widget.id, failed.error)
  assert.equal(words, 'The "Weather" widget on Home (id weather) fails: curl: (6) Could not resolve host. Please fix it.')
  // The composer it goes to is not here, so going there finds nothing.
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { querySelector: () => null } })
  t.after(() => Reflect.deleteProperty(globalThis, 'document'))
  useChat.getState().change({ type: 'typed', text: '' })
  askHobkin(words)
  assert.equal(useChat.getState().draft.text, words)
  useChat.getState().change({ type: 'typed', text: 'Also, my own note' })
  askHobkin(words)
  assert.equal(useChat.getState().draft.text, `Also, my own note\n\n${words}`, 'what the user wrote stays, and nothing is sent')
})

test('a board with a problem says so on Home', () => {
  const markup = draw({ ...boardOf(null), problem: 'The widgets file can\'t be read: it is not JSON.' })
  assert.match(markup, /role="status"[^>]*><p[^>]*>The widgets file can(&#x27;|')t be read: it is not JSON\.<\/p>/)
  assert.match(markup, /Ask hobkin/)
  assert.equal(placed(markup).length, 7, 'with Hobkin\'s own sections under it')
})
