import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { createInbox, filterOf, filterReports, newestFirst, type KindFilter } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'
import { useReports, watchFirstReport } from '../src/features/reports/store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'

/** `_specs/tla/reports/ReportFilters.tla`, with its names. Sets are written as sorted lists. */
interface State { kind: KindFilter; category: string | null; matches: string; unreadOnly: boolean; read: string; kept: string; open: string | null }

const REPORTS = ['mail', 'money', 'work']
const ROUTINES = ['mail', 'money']
const KINDS = ['all', 'scheduled', 'done'] as const

const set = (ids: Iterable<string>) => [...new Set(ids)].sort().join(' ')
const ids = (text: string) => text.split(' ').filter(Boolean)
const subsets = REPORTS.reduce<string[]>((all, id) => [...all, ...all.map((some) => set([...ids(some), id]))], [''])
const EVERY = set(REPORTS)

const listed = ({ kind, category, matches, unreadOnly, read, kept }: State): string => set(ids(matches).filter((id) =>
  (kind === 'all' || (kind === 'scheduled') === ROUTINES.includes(id))
  && (kind !== 'scheduled' || !category || category === id)
  && (!unreadOnly || !ids(read).includes(id) || ids(kept).includes(id))))
const keeping = (kept: string, { unreadOnly, read, open }: State): string => unreadOnly && open && !ids(read).includes(open) ? set([...ids(kept), open]) : kept

const row = (id: string, readState?: 'read') => ({
  id, title: subsets.filter((found) => ids(found).includes(id)).map((found) => `<${found}>`).join(''), body: `Useful: ${id}.`, outcome: 'completed',
  scheduleId: id === 'work' ? 'work.shop.do' : id, category: id, at: `2026-12-24T0${REPORTS.indexOf(id)}:00:00Z`, ...(readState && { readState }),
}) satisfies Report
const store = () => useReports.getState()
const shown = () => set(filterReports(newestFirst(store().inbox.reports), filterOf(store())).map(({ id }) => id))
const observe = (): State => {
  const { kind, category, title, unreadOnly, inbox, kept, openId } = store()
  return { kind, category, matches: title ? title.slice(1, -1) : EVERY, unreadOnly, read: set(inbox.read), kept: set(kept), open: openId }
}
/** Reads go to the sample's inbox at once. A home that is connected decides them in its next publication. */
const put = (state: State, sample: boolean) => useReports.setState({
  sample, ready: true, inbox: createInbox(REPORTS.map((id) => row(id)), ids(state.read)), kind: state.kind, category: state.category, title: `<${state.matches}>`,
  routineId: null, routineTitle: null, unreadOnly: state.unreadOnly, kept: new Set(ids(state.kept)), openId: state.open,
})

interface Action { name: string; sample?: true; model: (state: State) => State; act: (state: State) => void }
const kept = (state: State, from = state.kept): State => ({ ...state, kept: keeping(from, state) })
const actions: Action[] = [
  ...KINDS.map((kind): Action => ({ name: `ChooseKind ${kind}`, model: (state) => ({ ...state, kind, category: kind === 'scheduled' ? state.category : null }), act: () => store().setKind(kind) })),
  ...[...ROUTINES, null].map((category): Action => ({ name: `ChooseCategory ${category}`, model: (state) => ({ ...state, category, kind: category ? 'scheduled' : state.kind }), act: () => store().setCategory(category) })),
  ...subsets.map((matches): Action => ({ name: `Search ${matches}`, model: (state) => ({ ...state, matches }), act: () => store().setTitle(`<${matches}>`) })),
  ...[true, false].map((unreadOnly): Action => ({ name: `ChooseUnread ${unreadOnly}`, model: (state) => kept({ ...state, unreadOnly }, ''), act: () => store().setUnreadOnly(unreadOnly) })),
  ...REPORTS.map((open): Action => ({ name: `Open ${open}`, model: (state) => kept({ ...state, open }), act: () => store().open(open) })),
  { name: 'Close', model: (state) => ({ ...state, open: null }), act: () => store().close() },
  { name: 'ReadOpen', sample: true, model: (state) => state.open ? { ...state, read: set([...ids(state.read), state.open]) } : state, act: ({ open }) => { if (open) store().markRead(open) } },
  ...subsets.map((read): Action => ({
    name: `Publish ${read}`, model: (state) => kept({ ...state, read }),
    act: () => hostStore.setState((host) => applyHostMessage(host, { type: 'state', rev: 1, set: { reports: REPORTS.map((id) => row(id, ids(read).includes(id) ? 'read' : undefined)) } })),
  })),
  { name: 'MarkListed', sample: true, model: (state) => kept({ ...state, read: set([...ids(state.read), ...ids(listed(state))]) }, ''), act: () => void store().markAllRead(ids(shown())) },
  { name: 'Visit', model: (state) => ({ ...state, kept: set(ids(state.kept).filter((id) => id === state.open)) }), act: () => watchFirstReport()() },
  ...ROUTINES.map((category): Action => ({
    name: `Jump ${category}`, model: ({ read }) => ({ kind: 'scheduled', category, matches: EVERY, unreadOnly: false, read, kept: '', open: null }), act: () => store().openForCategory(category),
  })),
]

after(() => {
  hostStore.setState(initialHostState, true)
  store().openForCategory('calendar')
  store().setKind('all')
})

test('ReportFilters: the store does what the model does, from every state the model reaches', () => {
  hostStore.setState({ home: '/hobkin', link: 'open' })
  const seen = new Map<string, State>()
  const queue = subsets.flatMap((read) => [null, ...REPORTS].map((open): State => ({ kind: 'all', category: null, matches: EVERY, unreadOnly: false, read, kept: '', open })))
  for (const state of queue) seen.set(JSON.stringify(state), state)
  for (const state of queue) {
    const rows = listed(state)
    for (const { name, sample = false, model, act } of actions) {
      put(state, sample)
      if (shown() !== rows) assert.fail(`listed ${shown()}, not ${rows}: ${JSON.stringify(state)}`)
      act(state)
      const next = model(state)
      const after = observe()
      if (JSON.stringify(after) !== JSON.stringify(next)) assert.deepEqual(after, next, `${name} from ${JSON.stringify(state)}`)
      if (name === 'ReadOpen' && shown() !== rows) assert.fail(`reading ${state.open} changed the list: ${JSON.stringify(state)}`)
      const key = JSON.stringify(next)
      if (!seen.has(key)) { seen.set(key, next); queue.push(next) }
    }
  }
  assert.equal(seen.size, 9600, 'as many states as the model checker finds')
})

test('ReportFilters: a list that dropped the report being read would not match the model', () => {
  const state: State = { kind: 'all', category: null, matches: EVERY, unreadOnly: true, read: 'mail', kept: 'mail', open: 'mail' }
  assert.equal(listed(state), 'mail money work')
  assert.notEqual(listed({ ...state, kept: '' }), listed(state))
})
