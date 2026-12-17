import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { sha256 } from '#shared/review/sha256.ts'
import { useView } from '../src/app/view-store.ts'
import { hostRows } from '../src/features/actions/host.ts'
import { readDismissals, withDismissal } from '../src/features/home/dismissals.ts'
import { reportHighlight } from '../src/features/reports/highlight.ts'
import { createInbox } from '../src/features/reports/inbox.ts'
import type { Report } from '../src/features/reports/report.ts'
import { openHighlight } from '../src/features/reports/ReportHighlight.tsx'
import { unreadReportCount, useReports } from '../src/features/reports/store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { HostConnection } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState } from '../src/lib/host/state.ts'

const now = Date.parse('2026-12-15T14:00Z')
const hour = 3_600_000
const ago = (hours: number) => new Date(now - hours * hour).toISOString()
const critical: Report = { id: 'a', title: 'Account check', scheduleId: 'accounts', at: ago(3), outcome: 'completed',
  body: '**Critical:** The [certificate](https://example.org) expires **tomorrow**. More below.\nNext: Renew it.\n\nPrivate details.' }
const blocked: Report = { ...critical, id: 'b', scheduleId: 'releases', at: ago(1), body: 'Blocked: The build needs a signing key.' }
const notice: ChatMessage = { role: 'notice', id: `notice:report:${sha256(critical.id)}`, content: 'Already in Chat' }
const input = { now, home: '/fixture', inbox: createInbox([blocked, critical]), waiting: [], messages: [], dismissed: {} }

test('one recent explicit finding, critical first then newest, in plain words from the source', () => {
  const best = reportHighlight(input)
  assert.equal(best?.report, critical)
  assert.equal(best?.text, 'The certificate expires tomorrow.')
  const newer = { ...critical, id: 'newer', at: ago(2), body: `Critical: ${'A long finding. '.repeat(30).replaceAll('.', '')}` }
  const next = reportHighlight({ ...input, inbox: createInbox([critical, newer, blocked]) })
  assert.equal(next?.report, newer)
  assert.ok(next && next.text.length <= 140 && next.text.endsWith('…'))
  assert.equal(reportHighlight({ ...input, inbox: createInbox([critical, blocked], ['a']) })?.report, blocked)
  assert.equal(input.inbox.read.size, 0)
})

test('no escalation from age, backlog, a short rewrite, or an execution failure dressed up as news', () => {
  for (const row of [
    { at: ago(25) }, { at: ago(-1) }, { at: 'invalid' }, { outcome: 'failed' }, { outcome: 'interrupted' },
    { body: 'Useful: A new version.\nNext: Review it.' }, { body: 'Nothing new.' },
    { body: 'All good.', short: 'Critical: Not in the original.' },
    { scheduleId: 'catch-up', body: 'Blocked: 5 worker runs failed to finish.\n\n## Worker runs\n\nDetails.' },
    { scheduleId: 'catch-up', body: 'Critical: An old issue.\n\nThese are historical reports, not verified current issues.' },
  ]) assert.equal(reportHighlight({ ...input, inbox: createInbox([{ ...critical, ...row }]) }), null)
  const digest = { ...blocked, scheduleId: 'catch-up' }
  assert.equal(reportHighlight({ ...input, inbox: createInbox([digest]) })?.report, digest)
})

test('direct notices, digest links, session notices and a covered reply suppress only the news they carry', () => {
  const digest = { ...notice, id: 'digest' }
  const reply = { role: 'assistant' as const, id: 'reply', content: 'Covered.', coveredReports: [notice.id] }
  for (const message of [notice, reply,
    { ...digest, digest: { items: [{ id: 'line', reportId: critical.id, content: 'News' }] } },
    { ...digest, digest: { items: [{ id: notice.id, content: 'Legacy notice' }] } },
  ]) assert.equal(reportHighlight({ ...input, messages: [message] })?.report, blocked)
  const session = { ...critical, id: 'session:task' }
  assert.equal(reportHighlight({ ...input, inbox: createInbox([session]), messages: [{ ...notice, id: 'notice:session:task' }] }), null)
  assert.equal(reportHighlight({ ...input, messages: [{ ...notice, role: 'user' }] })?.report, critical)
})

test('a decision already asking for the next step, or blocking the same routine, stays in Action Items', () => {
  const item = { id: 'ask', key: null, from: 'Routine releases', at: ago(2), question: 'Renew it.', tldr: '',
    choices: [], recommended: null, why: null, changed: null, answerTo: { kind: 'action', id: 'releases' } }
  assert.equal(reportHighlight({ ...input, waiting: hostRows({ decisions: [item] }) }), null)
  const unrelated = { ...item, question: 'A different question?', answerTo: { kind: 'routine', id: 'accounts' } }
  assert.equal(reportHighlight({ ...input, waiting: hostRows({ decisions: [unrelated] }) })?.report, critical)
  const sameHeadline = { ...unrelated, tldr: 'The certificate expires tomorrow.' }
  assert.equal(reportHighlight({ ...input, waiting: hostRows({ decisions: [sameHeadline] }) })?.report, blocked)
})

test('dismissal quiets this batch across reloads, not the inbox or a new finding', () => {
  const best = reportHighlight(input)!
  const dismissed = readDismissals(JSON.stringify(withDismissal({}, best.dismissId, now)), now + hour)
  const later = { ...input, dismissed, now: now + hour }
  assert.equal(reportHighlight(later), null, 'no immediate replacement')
  assert.equal(reportHighlight({ ...later, home: '/other' })?.report, critical)
  const fresh = { ...blocked, id: 'fresh', at: ago(-0.5), body: 'Blocked: A new problem.' }
  assert.equal(reportHighlight({ ...later, inbox: createInbox([critical, blocked, fresh]) })?.report, fresh)
  assert.equal(reportHighlight({ ...input, dismissed: { 'problem:a': now } })?.report, blocked)
  assert.equal(input.inbox.read.size, 0)
})

test('the same finding does not resurface through another run or a catch-up', () => {
  const repeated = { ...critical, id: 'again', scheduleId: 'catch-up', at: ago(1), body: 'Critical: The certificate expires tomorrow. Different details.' }
  const inbox = createInbox([critical, repeated])
  assert.equal(reportHighlight({ ...input, inbox, messages: [notice] }), null)
  assert.equal(reportHighlight({ ...input, inbox: createInbox(inbox.reports, ['again']) }), null)
})

test('automatic coverage is not evidence the user saw the headline of an unread catch-up', () => {
  const covered = { ...critical, readState: 'caught-up' as const }
  const digest = { ...critical, id: 'digest', scheduleId: 'catch-up', at: ago(1) }
  const inbox = createInbox([covered, digest], [covered.id])
  assert.equal(reportHighlight({ ...input, inbox })?.report, digest)
  assert.equal(reportHighlight({ ...input, inbox, messages: [notice] }), null)
  assert.equal(reportHighlight({ ...input, inbox: createInbox([covered], [covered.id]) }), null)
})

test('sidebar opens exactly the published report, not its namesake, marks it read on click, and never sends a message', t => {
  const before = useView.getState()
  const calls: unknown[] = []
  t.mock.method(HostConnection.prototype, 'command', async (name: Parameters<HostConnection['command']>[0], args: Parameters<HostConnection['command']>[1]) => {
    calls.push([name, args])
    return { ok: true }
  })
  t.after(() => { hostStore.setState(initialHostState, true); useView.setState(before, true) })
  const sidebar = () => reportHighlight({ ...input, now: Date.now(), inbox: useReports.getState().inbox })
  useView.setState({ screen: 'home' })
  hostStore.setState({ home: '/fixture', link: 'open' })
  assert.equal(openHighlight(critical), false)
  const current = { ...critical, at: new Date(Date.now() - hour).toISOString() }
  const publish = (reports: Report[]) => hostStore.setState(state => applyHostMessage(state, { type: 'state', rev: 1, reset: true, set: { reports } }))
  publish([{ ...current, id: 'namesake', body: 'Useful: A different result.' }, current])
  const count = () => unreadReportCount(useReports.getState())
  assert.equal(count(), 2)
  const candidate = sidebar()
  assert.equal(candidate?.report, current)
  assert.equal(candidate?.text, 'The certificate expires tomorrow.')
  const messages = hostStore.getState().messages
  calls.length = 0
  assert.equal(openHighlight(candidate!.report), true)
  assert.equal(useView.getState().screen, 'reports')
  assert.equal(useReports.getState().openId, current.id)
  assert.equal(count(), 1)
  assert.deepEqual(calls, [['report.read', { id: current.id, dwellMs: 3000 }]])
  useView.setState({ screen: 'work' })
  useReports.getState().close()
  hostStore.setState(state => applyLink(state, 'lost'))
  assert.equal(openHighlight(current), false)
  hostStore.setState({ link: 'open' })
  publish([{ ...current, body: 'Critical: A different finding.' }])
  assert.equal(openHighlight(current), false)
  publish([{ ...current, readState: 'caught-up' }])
  assert.equal(sidebar(), null)
  assert.equal(count(), 0)
  assert.equal(openHighlight(current), false, 'a stale click cannot open a replacement')
  assert.equal(useView.getState().screen, 'work')
  assert.deepEqual(hostStore.getState().messages, messages)
})
