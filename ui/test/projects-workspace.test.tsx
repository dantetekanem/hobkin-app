import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { useState, type ComponentProps } from 'react'
import type { RunGuide, WorkProject } from '#shared/protocol/work.ts'
import { sampleWork } from '../src/features/work/sample.ts'
import { blankProject, makeItem } from '../src/features/projects/model.ts'
import { emptyShelf, shelfKey } from '../src/features/projects/artifact-shelf.ts'
import { mountView, passing, readViews } from './view-draws.ts'

const art = makeItem('one', 'Note', { title: 'Exterior', path: '', body: 'At dusk' }, 1)
const demo = { ...blankProject('demo', 'Demo', '/Film', ''), items: [art], board: [art.id] }
const data = new Map<string, string>()
const lookups: string[] = []
const pendingGuides = new Map<string, (guide: Partial<RunGuide>) => void>()
const opened: string[] = []
const reports = [{ id: 'r', scheduleId: 'work.film.do', outcome: 'completed', title: 'A delivery', body: '# Cut\n\n![tracker](https://invalid.test/a) [click](javascript:alert(1)) <iframe src="https://invalid.test"></iframe>' }]
const work = { projects: [] as WorkProject[] }
const host = { home: 'preview', epoch: 1, work, link: 'open', snapshotReady: true, snapshot: { connection: 'connected', reports, work } }
const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
after(() => { if (before) Object.defineProperty(globalThis, 'window', before); else Reflect.deleteProperty(globalThis, 'window') })
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
  getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value),
} } })
readViews({
  '@base-ui/react/dialog': { Dialog: { Title: passing } },
  'components/ui/button.tsx': { Button: ({ variant: _v, size: _s, ...props }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} /> },
  'features/projects/Connections.tsx': { Agents: passing, WorkConnection: passing },
  'features/projects/Editors.tsx': { MaterialEditor: passing, ProjectEditor: passing },
  'features/projects/Tables.tsx': { Tables: passing },
  'features/viewer/use-file.ts': { useFile: () => ({ status: 'loading' }) },
  'features/viewer/shown-file.ts': { loadShown: async () => ({ kind: 'link' }), whenNearView: () => () => {} },
  'features/reports/store.ts': { useReports: (select: (value: unknown) => unknown) => select({ ready: true, sample: false, inbox: { reports } }), openPublishedReport: () => true },
  'features/review/review-journey-drive.ts': { openPreparedReviewFor: () => null },
  'app/view-store.ts': { useView: { getState: () => ({ openProject: (slug: string) => opened.push(slug), openScreen: (name: string) => opened.push(name) }) } },
  'components/ui/dialog.tsx': { Dialog: passing, DialogTitle: passing, DialogDescription: passing, DialogContent: passing },
  'components/ui/input.tsx': { Input: (props: ComponentProps<'input'>) => <input {...props} /> },
  'lib/host/index.ts': { useHost: (select: (value: typeof host) => unknown) => select(host), hostStore: { getState: () => host }, runCommand: async (name: string, args: { slug: string }) => {
    lookups.push(name)
    if (name === 'work.guide.read') return new Promise(resolve => pendingGuides.set(args.slug, resolve))
    if (name === 'work.metrics') return { decided: [], gaps: [] }
    return { folder: '/home/demo/Film' }
  } },
})
const { Workspace } = await import('../src/features/projects/Projects.tsx')

test('the board resolves home once for agent matching, not on every view change', async () => {
  const page = await mountView(() => <Workspace home="three" initial={{ ...demo, root: '~/Film' }} reviews={null} onClose={() => {}} />, true)
  try {
    assert.deepEqual(lookups, [])
    for (const name of ['Agents', 'Storyboard', 'Agents']) {
      const button = page.container.querySelectorAll('button').find(b => b.textContent.includes(name))
      assert.ok(button)
      await page.change(() => button.click())
    }
    assert.deepEqual(lookups, ['work.project.look'])
  } finally { await page.unmount() }
})

test('reviews survive closing the workspace, are scoped to the host, and route back to the same material', async () => {
  const open = (home: string) => mountView(() => <Workspace home={home} initial={demo} reviews={null} onClose={() => {}} />, true)
  const first = await open('one')
  try {
    const button = first.container.querySelector('button[aria-label="Keep"]')!
    await first.change(() => button.click())
    assert.equal(String(button.getAttribute('aria-pressed')), 'true')
  } finally { await first.unmount() }
  const other = await open('two')
  try { assert.equal(String(other.container.querySelector('button[aria-label="Keep"]')?.getAttribute('aria-pressed')), 'false') }
  finally { await other.unmount() }
  const again = await open('one')
  try {
    assert.equal(String(again.container.querySelector('button[aria-label="Keep"]')?.getAttribute('aria-pressed')), 'true')
    const click = async (name: string) => {
      const button = again.container.querySelectorAll('button').find(button => button.textContent.includes(name))
      assert.ok(button, name)
      await again.change(() => button.click())
    }
    await click('Reviews')
    await click('Kept')
    await click('Exterior')
    assert.ok(again.container.querySelector('button[aria-label="Keep"]'))
  } finally { await again.unmount() }
})

test('a connecting host starts at its first real project when Work arrives, not the studio example', async () => {
  const project = { ...sampleWork().projects[0]!, name: 'Trip', slug: 'trip', state: 'chosen' as const, kind: 'goal' as const }
  let connect: () => void
  function Delayed() {
    const [ready, setReady] = useState(false)
    connect = () => setReady(true)
    return <Workspace home="connecting" epoch={2} work={ready ? { projects: [project], finished: [] } : null} initial={demo} reviews={null} onClose={() => {}} />
  }
  const page = await mountView(() => <Delayed />, true)
  try {
    assert.doesNotMatch(page.container.textContent, /Exterior/)
    await page.change(() => connect())
    assert.match(page.container.textContent, /No artifacts/)
    assert.doesNotMatch(page.container.textContent, /Exterior/)
    await page.change(() => page.container.querySelector('select')!.choose('local:demo'))
    assert.match(page.container.textContent, /Exterior/)
  } finally { await page.unmount() }
})

test('reviewing a local revision does not load a reference or mark the earlier copy', async () => {
  lookups.length = 0
  const project = { ...sampleWork().projects[0]!, slug: 'cut', name: 'Cut', kind: 'goal' as const, state: 'chosen' as const, path: '/Cut' }
  host.work.projects = [project]
  const key = shelfKey('preview', project, project.path)
  const draft = { title: 'Release notes', at: '2026-12-30T10:00:00Z', location: 'releases/game.zip', label: 'alpha', body: 'Draft', reviewed: false }
  const shelf = { ...emptyShelf(), items: [{ id: 'build', editions: [draft, { ...draft, label: 'beta', body: '## Ready for QA' }] }] }
  data.set(key, JSON.stringify(shelf))
  const page = await mountView(() => <Workspace home="preview" epoch={1} initial={demo} work={{ projects: [project], finished: [] }} reviews={null} onClose={() => {}} />, true)
  const click = async (label: string) => {
    const button = page.container.querySelectorAll('button').find(node => node.textContent.includes(label))
    assert.ok(button, label)
    await page.change(() => button.click())
  }
  try {
    await click('Release notes')
    assert.match(page.container.textContent, /\/Cut\/releases\/game.zip/)
    assert.match(page.container.textContent, /Ready for QA/)
    assert.match(page.container.textContent, /- Draft/)
    await click('Mark reviewed locally')
    assert.deepEqual(JSON.parse(data.get(key)!).items[0].editions, [draft, { ...draft, label: 'beta', body: '## Ready for QA', reviewed: true }])
    await click('Needs review')
    assert.match(page.container.textContent, /No matching artifacts/)
    await click('Clear filters')
    assert.match(page.container.textContent, /Reviewed locally/)
    assert.deepEqual(lookups, [])
  } finally { await page.unmount() }
})

test('the live picker follows all chosen projects, isolates late guides and restores notes without touching the studio', async () => {
  lookups.length = 0
  const base = { ...sampleWork().projects[0]!, state: 'chosen' as const, models: [], kind: 'code' as const, paused: false }
  const film = { ...base, name: 'Film', slug: 'film', path: '/Studio/Film' }
  const goal = { ...base, name: 'Moving', slug: 'move', kind: 'goal' as const, paused: true, path: '/Moving' }
  const roster = [film, goal, ...Array.from({ length: 11 }, (_, i) => ({ ...base, name: `Tool ${i}`, slug: `tool-${i}` })),
    ...(['skipped', 'proposed', 'dropped'] as const).map(state => ({ ...base, state, name: 'Hidden', slug: state }))]
  host.snapshot.work.projects = roster
  const studioKey = 'hobkin.projects.preview.v1:preview'
  const boards = JSON.stringify([demo, blankProject('film', 'My film', '/Another', '')])
  data.set(studioKey, boards)
  let update: (projects: WorkProject[]) => void
  function Mounted() {
    const [projects, set] = useState<WorkProject[]>(roster)
    update = set
    return <Workspace home="preview" epoch={1} initial={demo} preferred="film" work={{ projects, finished: [] }} reviews={{ reviews: [] }} onClose={() => {}} />
  }
  const page = await mountView(() => <Mounted />, true)
  const { container } = page
  const select = container.querySelector('select[aria-label="Current project"]')!
  const click = async (name: string) => {
    const button = container.querySelectorAll('button').find(b => b.textContent.includes(name))
    assert.ok(button, name)
    await page.change(() => button.click())
  }
  try {
    assert.equal(select.options.length, 15)
    assert.match(select.textContent, /Moving.*Paused/)
    assert.doesNotMatch(select.textContent, /Hidden/)
    assert.match(container.textContent, /A delivery/)
    assert.doesNotMatch(container.textContent, /Exterior/)
    await click('A delivery')
    assert.match(container.textContent, /Cut/)
    assert.equal(container.querySelector('img, iframe, a, script'), null)
    const field = container.querySelector('textarea[aria-label="Local note"]')!
    await page.change(() => { field.value = 'Check the lighting'; field.input() })
    await click('Save note')
    assert.ok([...data.values()].some(value => value.includes('Check the lighting')))
    await page.change(() => select.choose('work:move'))
    await page.change(() => pendingGuides.get('film')!({ slug: 'film', text: 'Private guide', sources: [] }))
    assert.doesNotMatch(container.textContent, /Private guide|Check the lighting|A delivery/)
    assert.match(container.textContent, /No artifacts/)
    await page.change(() => select.choose('work:film'))
    await click('Run guide')
    assert.match(container.textContent, /Private guide/)
    await page.change(() => update(roster.filter(p => p.slug !== 'film')))
    assert.doesNotMatch(container.textContent, /Private guide|Check the lighting|A delivery|Exterior/)
    await page.change(() => update([{ ...film, paused: true }, ...roster.slice(1)]))
    await page.change(() => select.choose('work:film'))
    await click('A delivery')
    assert.match(container.textContent, /Saved locally/)
    const search = container.querySelector('input[aria-label="Search artifacts"]')!
    await page.change(() => { search.value = 'lighting'; search.input() })
    assert.match(container.textContent, /A delivery/)
    assert.doesNotMatch(container.textContent, /Private guide|Run guide/)
    assert.deepEqual(lookups.sort(), ['work.guide.read', 'work.metrics'])
    assert.equal(data.get(studioKey), boards)
    assert.equal([...data.values()].some(value => value.includes('Private guide') || value.includes('A delivery')), false)
    await click('Open report')
    assert.deepEqual(opened, ['reports'])
  } finally { await page.unmount() }
})
