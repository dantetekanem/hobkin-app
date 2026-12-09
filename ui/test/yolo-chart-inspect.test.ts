import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { emptyMetricsDay } from '#shared/protocol/metrics.ts'
import { projectYoloWindowView } from 'hobkin/src/cli/work/yolo-window-contract.mjs'
import { ByItselfChart, GatesRow } from '../src/features/work/YoloScreen.tsx'
import { byItselfBars, gates } from '../src/features/work/yolo-page.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { useView } from '../src/app/view-store.ts'
import { mountedYoloChoices } from '../src/app/yolo-choices.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import { sampleWork } from '../src/features/work/sample.ts'
import { SAMPLE_YOLO } from '../src/features/settings/yolo.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'

test('inspect reads committed native current gates and dated history, not prose, missing marks or host history', () => {
  const h = hostStore.getState(), v = useView.getState(), f = mountedPage()
  const action = { kind: 'open-yolo', project: null, inspect: true } as const
  const yolo = { ...SAMPLE_YOLO, on: true, rate: 8, projects: [{ ...SAMPLE_YOLO.projects[0]!, on: true, ready: true, changes: [
    { item: 'a', title: 'a', kind: null, rate: 9, why: null },
    { item: 'b', title: 'b', kind: null, rate: 7, why: 'PRIVATE HOLD REASON' },
  ] }] }
  try {
    hostStore.setState({ home: '/fixture/yolo', epoch: 1, link: 'open', owner: { state: 'live', limits: { images: 0, imageBytes: 0 } }, snapshotReady: true, snapshot: { ...h.snapshot, connection: 'connected' }, work: { ...sampleWork(), yolo } })
    f.mount('yolo'); useView.setState({ screen: 'yolo' })
    const root = f.mark('yolo', 'region', { 'data-yolo-page': '' })
    const observed: UiDriveObservation = { screen: 'yolo', routeKey: 'yolo', visible: true, owner: f.content(), focus: null, overlay: null, overlayStack: [], selection: null, controls: [] }
    const drive = mountedYoloChoices(f.document, (n): n is HTMLElement => !!n?.isConnected, () => true)
    const inspect = () => drive.start(action, observed, () => true)!(observed)
    const view = (receipt: unknown) => ({ screen: 'yolo', revision: 1, visible: true, focus: null, selection: null, overlay: null, overlayStack: [], yolo: receipt })
    const decode = (receipt: unknown) => projectYoloWindowView(action, view(receipt), 'fixture-token')
    function commit(marker: string, html: string) {
      const raw = html.match(new RegExp(`${marker}="([^"]+)"`))?.[1]?.replaceAll('&quot;', '"')
      assert.ok(raw)
      const node = f.element(); node.attrs.set(marker, raw)
      root.selectors.set(`[${marker}]`, node)
      return node
    }
    const base = { project: null, inspect: true, trust: [], targets: [] }
    assert.deepEqual(decode(inspect()), view(base))
    const gatesNow = { finished: 2, rated: 1, free: 1, waiting: 1 }
    const gateMarker = commit('data-yolo-gates-now', renderToStaticMarkup(createElement(GatesRow, { counted: gates(yolo, { waits: null, paused: new Set() }), rate: 8, merged: 'PRIVATE HISTORICAL PROSE' })))
    assert.deepEqual(decode(inspect()), view({ ...base, charts: { gatesNow } }))
    const chart = (bars: ReturnType<typeof byItselfBars>, reading = false) => commit('data-yolo-daily-merges', renderToStaticMarkup(createElement(ByItselfChart, { bars, reading, note: 'PRIVATE NOTE' })))
    const expected = (mergedByItselfByDay: unknown) => view({ ...base, charts: { gatesNow, mergedByItselfByDay } })
    chart(null, true)
    assert.deepEqual(decode(inspect()), expected({ status: 'loading' }))
    chart(null)
    assert.deepEqual(decode(inspect()), expected({ status: 'no-data' }))
    const dates = [{ ...emptyMetricsDay('2026-11-01'), mergedByItself: 9 }, emptyMetricsDay('2026-11-02')]
    const node = chart(byItselfBars(dates))
    const ready = { status: 'ready', days: [{ day: '2026-11-01', count: 9 }, { day: '2026-11-02', count: 0 }] }
    assert.deepEqual(decode(inspect()), expected(ready))
    node.isConnected = false
    assert.deepEqual(decode(inspect()), view({ ...base, charts: { gatesNow } }))
    node.isConnected = true
    node.attrs.set('data-yolo-daily-merges', JSON.stringify({ ...ready, note: 'secret' }))
    assert.equal(inspect(), 'unavailable')
    for (const malformed of [
      { status: 'loading', days: [] }, { status: 'ready', days: [{ day: '2026-02-30', count: 0 }] },
      { status: 'ready', days: Array(31).fill(ready.days[0]) }, { status: 'ready', days: [{ day: '2026-11-02', count: -1 }] },
      { status: 'ready', days: [ready.days[0], ready.days[0]] },
    ]) assert.throws(() => projectYoloWindowView(action, expected(malformed), 'fixture-token'))
    assert.throws(() => decode({ ...base, charts: { gatesNow: { ...gatesNow, held: 1 } } }))
    gateMarker.attrs.set('data-yolo-gates-now', JSON.stringify({ finished: 0, rated: 0, free: 0, waiting: 0 }))
    node.isConnected = false
    assert.deepEqual(decode(inspect()), view({ ...base, charts: { gatesNow: { finished: 0, rated: 0, free: 0, waiting: 0 } } }))
  } finally { hostStore.setState(h, true); useView.setState(v, true) }
})
