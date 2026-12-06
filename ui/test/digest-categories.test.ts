import assert from 'node:assert/strict'
import test from 'node:test'
import { createElement } from 'react'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { readDigest } from '../src/features/chat/digest.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

readViews({
  'motion/react': { motion: stillMotion, AnimatePresence: passing, useReducedMotion: () => true },
  'features/schedules/ScheduleRuns.tsx': { ScheduleRuns: passing },
  'features/chat/StoredImages.tsx': { StoredImages: passing },
  'features/chat/markdown.ts': { MessageText: passing, GrowingMarkdown: passing, BufferedMarkdown: passing, bufferedBlocksOf: () => [] },
})
const { DigestScreen } = await import('../src/features/chat/DigestScreen.tsx')
const { hostStore } = await import('../src/lib/host/client.ts')
const { useReports } = await import('../src/features/reports/store.ts')
const { useView } = await import('../src/app/view-store.ts')

type Element = Awaited<ReturnType<typeof mountView>>['container']
function buttons(node: Element): Element[] {
  return node.nodeName === 'BUTTON' ? [node] : node.childNodes.flatMap(buttons)
}

test('categorized DigestScreen groups items by priority and category, shows folded count, and links straight into Reports category filter', async () => {
  const msg: ChatMessage = {
    id: 'notice:digest:cat-1',
    at: '2026-12-06T12:07:00Z',
    role: 'notice',
    content: 'Digest: 1 for today, 2 that can wait.',
    digest: {
      levels: { P1: 1, P2: 2 },
      categories: { finances: 1, communication: 1, work: 1 },
      preview: 'Finances (1), Communication (1), Work (1) · Rent invoice due Friday',
      items: [
        { id: 'notice:report:f1', reportId: 'f1', level: 'P1', category: 'finances', content: 'Budget watch: Rent invoice due Friday.' },
        { id: 'notice:report:c1', reportId: 'c1', level: 'P2', category: 'communication', foldedCount: 6, content: 'Slack check: 2 design threads active.' },
        { id: 'notice:report:w1', reportId: 'w1', level: 'P2', category: 'work', foldedCount: 4, content: 'Finances app: 4 branches finished.' },
      ],
    },
  }

  const parsed = readDigest(msg)
  assert.equal(parsed?.preview, 'Finances (1), Communication (1), Work (1) · Rent invoice due Friday')
  assert.equal(parsed?.lines[1]?.foldedCount, 6)

  hostStore.setState({
    home: '/digest-cat-test',
    link: 'open',
    messages: [msg],
    snapshot: {
      reports: [
        { id: 'f1', title: 'Budget watch', category: 'finances', body: 'Rent invoice due Friday.', outcome: 'completed' },
        { id: 'c1', title: 'Slack check', category: 'communication', body: '2 design threads active.', outcome: 'completed' },
      ],
    },
    snapshotReady: true,
  })
  useView.getState().openDigest(msg.id)

  const mounted = await mountView(() => createElement(DigestScreen))
  try {
    const text = mounted.container.textContent
    assert.match(text, /Needs you today \(1\)/)
    assert.match(text, /Communication \(1\)/)
    assert.match(text, /Work mode \(1\)/)
    assert.match(text, /6 updates folded/)
    assert.match(text, /4 updates folded/)

    const seeInReports = buttons(mounted.container).find(btn => btn.textContent === 'See in Reports')
    assert.ok(seeInReports, 'routine category exposes See in Reports link')
    await mounted.change(() => seeInReports!.click())
    assert.equal(useView.getState().screen, 'reports')
    assert.equal(useReports.getState().category, 'communication')
  } finally {
    await mounted.unmount()
  }
})
