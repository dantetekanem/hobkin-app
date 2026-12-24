import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { createElement } from 'react'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

readViews({
  'motion/react': { motion: stillMotion, AnimatePresence: passing, useReducedMotion: () => true },
  'features/schedules/ScheduleRuns.tsx': { ScheduleRuns: passing },
  'features/chat/StoredImages.tsx': { StoredImages: passing },
  'features/chat/markdown.ts': { MessageText: passing, GrowingMarkdown: passing, BufferedMarkdown: passing, bufferedBlocksOf: () => [], drawReplyWith: passing },
})
const { MessageList } = await import('../src/features/chat/MessageList.tsx')
const { DigestScreen } = await import('../src/features/chat/DigestScreen.tsx')
const { buildConversation } = await import('../src/features/chat/conversation.ts')
const { hostStore } = await import('../src/lib/host/client.ts')
const { useReports } = await import('../src/features/reports/store.ts')
const { useView } = await import('../src/app/view-store.ts')

type Element = Awaited<ReturnType<typeof mountView>>['container']
function buttons(node: Element): Element[] {
  return node.nodeName === 'BUTTON' ? [node] : node.childNodes.flatMap(buttons)
}

const reports = ['first', 'second'].map(id => ({ id, title: 'Email follow-ups', body: id, outcome: 'completed' }))
const items = [...reports, { id: 'deleted' }].map(({ id }) => ({
  id: `notice:report:${createHash('sha256').update(id).digest('hex')}`, level: 'P2' as const, category: 'communication', ...(id === 'first' ? { foldedCount: 3 } : {}), content: `Email follow-ups: ${id}. Next: reply.`,
}))
const older: ChatMessage = { id: 'notice:digest:old', at: '2026-11-01T09:00:00Z', role: 'notice', content: 'Digest: 3 that can wait.', digest: { items } }
const newer: ChatMessage = { ...older, id: 'notice:digest:new', at: '2026-11-02T09:00:00Z', content: 'Digest: 1 for today.', digest: { items: [items[0]!] } }
const scroll = { pinned: true, scroller: { current: null }, content: { current: null }, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }

test('activating a saved chat digest opens only that page; each available item opens its own report', async () => {
  const messages = [older, newer]
  hostStore.setState({ home: '/digest-test', link: 'open' })
  hostStore.setState({ messages, snapshot: { reports }, snapshotReady: true })
  const days = buildConversation({ messages, now: Date.parse('2026-11-02T10:00:00Z') })
  const mounted = await mountView(() => [
    createElement(MessageList, { key: 'chat', days, epoch: 1, scroll, empty: '' }),
    useView(view => view.screen) === 'digest' ? createElement(DigestScreen, { key: 'page' }) : null,
  ])
  const controls = () => buttons(mounted.container)
  try {
    assert.equal(controls().length, 2)
    await mounted.change(() => controls()[0]!.click())
    assert.equal(useView.getState().digestId, older.id)
    assert.equal(useReports.getState().openId, null)
    assert.match(mounted.container.textContent, /Email follow-ups: deleted\. Next: reply\.No detail available/)
    for (const [i, report] of reports.entries()) {
      const links = controls().filter(button => button.textContent === 'Open report')
      assert.equal(links.length, 2)
      await mounted.change(() => links[i]!.click())
      assert.equal(useReports.getState().openId, report.id)
      assert.equal(useView.getState().screen, 'reports')
      await mounted.change(() => useView.getState().back())
      assert.equal(useView.getState().digestId, older.id)
    }
    await mounted.change(() => controls()[1]!.click())
    assert.equal(useView.getState().digestId, newer.id)
    assert.match(mounted.container.textContent, /3 updates folded/)
    assert.equal(controls().filter(button => button.textContent === 'Open report').length, 1)
    await mounted.change(() => { useReports.getState().setKind('done'); useReports.getState().setUnreadOnly(true); useReports.getState().setTitle('unrelated'); useReports.getState().setRoutine('wrong') })
    await mounted.change(() => controls().find(button => button.textContent === 'See in Reports')!.click())
    assert.equal(useView.getState().screen, 'reports')
    assert.deepEqual([useReports.getState().category, useReports.getState().kind, useReports.getState().title, useReports.getState().routineId, useReports.getState().unreadOnly, useReports.getState().openId], ['communication','scheduled','',null,false,null])
    await mounted.change(() => useView.getState().back())
    await mounted.change(() => hostStore.setState({ home: '/other', snapshotReady: false }))
    assert.doesNotMatch(mounted.container.textContent, /Email follow-ups/)
  } finally { await mounted.unmount() }
})
