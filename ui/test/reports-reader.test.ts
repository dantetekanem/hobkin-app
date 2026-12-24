import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { SavedJobSession } from '#shared/commands/registry.ts'
import type { Report } from '../src/features/reports/report.ts'
import { readerParts } from '../src/features/reports/report.ts'
import { foldLabel, foldStartsOpen, nextUnreadReport, readerHeadline, shouldLeadWithShort } from '../src/features/reports/reader-model.ts'
import { foldsOf } from '../src/features/reports/folds.ts'
import { formatRunDuration, parseHowItRan } from '../src/features/reports/how-it-ran.ts'
import { createRunFactsCache } from '../src/features/reports/run-facts.ts'
import { ReportMarkdown } from '../src/features/reports/ReportMarkdown.tsx'

const report = (over: Partial<Report> = {}): Report => ({
  id: 'run:1',
  title: 'Morning fincol collection',
  scheduleId: 'morning-fincol-collection',
  at: '2026-12-24T08:45:00.000Z',
  body: 'Useful: Everything synced cleanly.\n\nAll four balances updated.',
  outcome: 'completed',
  ...over,
})

test('readerHeadline leads with the triage finding and splits or tightens very long findings', () => {
  const normal = report({ body: 'Critical: Scotiabank download failed.\n\nNext: Rerun fincol.\n\nDetails follow.' })
  const parts = readerParts(normal)
  assert.deepEqual(readerHeadline(normal, parts.triage), {
    headline: 'Scotiabank download failed.',
    overflow: null,
    compact: false,
    tone: 'critical',
    outcomeNote: null,
  })

  const twoSentences = `${'A'.repeat(90)}. ${'B'.repeat(180)}.`
  const longSplit = report({ body: `Useful: ${twoSentences}\n\nBody.` })
  const splitRes = readerHeadline(longSplit, readerParts(longSplit).triage)
  assert.equal(splitRes.headline, `${'A'.repeat(90)}.`)
  assert.equal(splitRes.overflow, `${'B'.repeat(180)}.`)
  assert.equal(splitRes.compact, false)

  const oneHuge = 'word '.repeat(60).trim()
  const hugeReport = report({ body: `Useful: ${oneHuge}\n\nBody.` })
  const hugeRes = readerHeadline(hugeReport, readerParts(hugeReport).triage)
  assert.equal(hugeRes.headline, oneHuge)
  assert.equal(hugeRes.overflow, null)
  assert.equal(hugeRes.compact, true)

  const failed = report({ body: 'Could not connect.', outcome: 'failed' })
  const failedRes = readerHeadline(failed, readerParts(failed).triage)
  assert.equal(failedRes.headline, 'Morning fincol collection')
  assert.equal(failedRes.tone, 'critical')
  assert.ok(failedRes.outcomeNote?.includes('failed'))
})

test('shouldLeadWithShort leads only on genuinely long visible non-critical reports', () => {
  const longBody = `Useful: Summary finding.\n\n${'Detailed verification note about a check result. '.repeat(60)}`
  const mediumWithFold = `Useful: Summary finding.\n\n${'Normal visible report paragraph text here. '.repeat(35)}\n\n<details><summary>Verification</summary>\n\n${'Long fold evidence line here. '.repeat(60)}\n\n</details>`
  const shortText = 'Summary finding with two key facts.'

  assert.equal(shouldLeadWithShort(report({ body: longBody, short: shortText })), shortText)
  assert.equal(shouldLeadWithShort(report({ body: mediumWithFold, short: shortText })), null, 'words inside collapsed folds do not force short-first mode')
  assert.equal(shouldLeadWithShort(report({ body: 'Useful: Short report.\n\nJust two sentences here.', short: 'Short summary.' })), null)
  assert.equal(shouldLeadWithShort(report({ body: longBody, short: longBody.slice(0, Math.floor(longBody.length * 0.8)) })), null)
  assert.equal(shouldLeadWithShort(report({ body: `Critical: Urgent failure.\n\n${'Extra detail line. '.repeat(140)}`, short: shortText })), null)
  assert.equal(shouldLeadWithShort(report({ body: `Blocked: Needs login.\n\n${'Extra detail line. '.repeat(140)}`, short: shortText })), null)
  assert.equal(shouldLeadWithShort(report({ body: longBody })), null)
})

test('nextUnreadReport picks the next unread after openId, wraps around, and excludes openId', () => {
  const a = report({ id: 'a' })
  const b = report({ id: 'b' })
  const c = report({ id: 'c' })
  const d = report({ id: 'd' })
  const list = [a, b, c, d]

  assert.equal(nextUnreadReport(list, 'a', new Set(['a', 'b']))?.id, 'c')
  assert.equal(nextUnreadReport(list, 'c', new Set(['b', 'c', 'd']))?.id, 'a')
  assert.equal(nextUnreadReport(list, 'a', new Set(['b', 'c', 'd'])), null)
  assert.equal(nextUnreadReport(list, 'a', new Set(['a', 'b', 'c', 'd'])), null)
})

test('foldLabel turns Verification and default Details folds into See more / See less while keeping specific labels', () => {
  assert.equal(foldLabel('Verification', false), 'See more')
  assert.equal(foldLabel('Verification', true), 'See less')
  assert.equal(foldLabel('verification', false), 'See more')
  assert.equal(foldLabel('Details', false), 'See more')
  assert.equal(foldLabel('', true), 'See less')
  assert.equal(foldLabel('Error details', false), 'Error details')
  assert.equal(foldLabel('Error details', true), 'Error details')
})

test('parseHowItRan extracts Asked, labeled tool steps, failure flags, model, cost, and duration', () => {
  const session: SavedJobSession = {
    report: 'run:1',
    run: 'job-1',
    cut: false,
    skipped: 0,
    limit: 2 * 1024 * 1024,
    entries: [
      { id: 'e1', type: 'message', timestamp: '2026-12-24T08:42:03.000Z', message: { role: 'user', content: 'Check finances\nand report issues.' } },
      {
        id: 'e2',
        type: 'message',
        timestamp: '2026-12-24T08:42:09.000Z',
        message: {
          role: 'assistant',
          model: 'openai/gpt-6.2-sol',
          usage: { cost: { total: 0.12 } },
          content: [
            { type: 'toolCall', id: 'tc1', name: 'read', arguments: { path: 'docs/category-remapping.md' } },
            { type: 'toolCall', id: 'tc2', name: 'bash', arguments: { command: 'rg -n foo bar' } },
            { type: 'toolCall', id: 'tc3', name: 'bash', arguments: { command: './broken.sh' } },
          ],
        },
      },
      { id: 'e3', type: 'message', timestamp: '2026-12-24T08:42:10.000Z', message: { role: 'toolResult', toolCallId: 'tc1', toolName: 'read', isError: false, content: [{ type: 'text', text: 'ok' }] } },
      { id: 'e4', type: 'message', timestamp: '2026-12-24T08:42:11.000Z', message: { role: 'toolResult', toolCallId: 'tc2', toolName: 'bash', isError: false, content: [{ type: 'text', text: 'match' }] } },
      { id: 'e5', type: 'message', timestamp: '2026-12-24T08:42:12.000Z', message: { role: 'toolResult', toolCallId: 'tc3', toolName: 'bash', isError: true, content: [{ type: 'text', text: 'exit 1' }] } },
      { id: 'e6', type: 'message', timestamp: '2026-12-24T08:45:10.000Z', message: { role: 'assistant', model: 'openai/gpt-6.2-sol', usage: { cost: { total: 0.13 } }, content: [{ type: 'text', text: 'Done.' }] } },
    ],
  }

  const parsed = parseHowItRan(session)
  assert.equal(parsed.model, 'gpt-6.2-sol')
  assert.equal(parsed.usd, 0.25)
  assert.equal(parsed.durationSec, 187)
  assert.equal(formatRunDuration(parsed.durationSec!), '3 min 7 s')
  assert.equal(formatRunDuration(45), '45 s')
  assert.equal(parsed.steps.length, 5)
  assert.deepEqual(
    parsed.steps.map(({ verb, text, mono, failed }) => ({ verb, text, mono, failed })),
    [
      { verb: 'Asked', text: 'Check finances and report issues.', mono: false, failed: false },
      { verb: 'Read', text: 'docs/category-remapping.md', mono: true, failed: false },
      { verb: 'Search', text: 'rg -n foo bar', mono: true, failed: false },
      { verb: 'Run', text: './broken.sh', mono: true, failed: true },
      { verb: 'Wrote', text: 'Done.', mono: false, failed: false },
    ],
  )
})

test('run facts cache coalesces concurrent requests, caches per home/epoch/routine, and skips non-routine reports', async () => {
  let calls = 0
  const fetchDetail = async (_id: string) => {
    calls += 1
    await Promise.resolve()
    return {
      log: [
        '- 2026-12-24T08:45:02.000Z | scheduled | completed | 187s | $0.25 | Critical: Failed',
        '- 2026-12-23T08:45:00.000Z | scheduled | completed | 61s | $0.09 | Useful: Ok',
      ],
    }
  }
  const cache = createRunFactsCache(fetchDetail)
  const r1 = report({ id: 'r1', scheduleId: 'morning-fincol-collection', at: '2026-12-24T08:45:00.000Z' })
  const r2 = report({ id: 'r2', scheduleId: 'morning-fincol-collection', at: '2026-12-23T08:45:05.000Z' })
  const work = report({ id: 'w1', scheduleId: 'work.hobkin.fix', at: '2026-12-24T08:45:00.000Z' })

  const [f1, f2, fw] = await Promise.all([
    cache.read('home-a', 1, r1),
    cache.read('home-a', 1, r2),
    cache.read('home-a', 1, work),
  ])
  assert.equal(calls, 1, 'concurrent lookups for the same routine share one host call')
  assert.deepEqual(f1, { seconds: 187, usd: 0.25 })
  assert.deepEqual(f2, { seconds: 61, usd: 0.09 })
  assert.equal(fw, null)

  // Cached lookup does not call the host again; epoch change invalidates.
  assert.deepEqual(await cache.read('home-a', 1, r1), { seconds: 187, usd: 0.25 })
  assert.equal(calls, 1)
  await cache.read('home-a', 2, r1)
  assert.equal(calls, 2)
})

test('foldStartsOpen expands small plain-text folds and keeps large, code, table, nested, or error folds collapsed', () => {
  const foldOf = (md: string) => {
    const part = foldsOf(md).find((p) => p.kind === 'fold')
    assert.ok(part && part.kind === 'fold')
    return part
  }

  assert.equal(foldStartsOpen(foldOf('<details><summary>Verification</summary>\n\nChecked every endpoint cleanly.\n\n</details>')), true)
  assert.equal(foldStartsOpen(foldOf(`<details><summary>Verification</summary>\n\n${'Checked an extra verification item in detail. '.repeat(18)}\n\n</details>`)), false)
  assert.equal(foldStartsOpen(foldOf('<details><summary>Error details</summary>\n\nShort error message.\n\n</details>')), false)
  assert.equal(foldStartsOpen(foldOf('<details><summary>Verification</summary>\n\n```sh\necho ok\n```\n\n</details>')), false)
  assert.equal(foldStartsOpen(foldOf('<details><summary>Verification</summary>\n\n| A | B |\n| - | - |\n| 1 | 2 |\n\n</details>')), false)
  assert.equal(foldStartsOpen(foldOf('<details><summary>Outer</summary>\n\n<details><summary>Inner</summary>\n\nHi\n\n</details>\n\n</details>')), false)
  assert.equal(foldStartsOpen(foldOf('<details open><summary>Error details</summary>\n\nExplicitly open.\n\n</details>')), true)
})

test('ReportMarkdown expands small Verification folds by default and collapses large ones without boxes', () => {
  const smallHtml = renderToStaticMarkup(createElement(ReportMarkdown, {
    text: 'All checks passed.\n\n<details><summary>Verification</summary>\n\nChecked every endpoint.\n\n</details>',
  }))
  assert.match(smallHtml, /<details open=""/)
  assert.match(smallHtml, />See less</)
  assert.doesNotMatch(smallHtml, />Verification</)
  assert.doesNotMatch(smallHtml, /border-border bg-surface-2/)

  const largeHtml = renderToStaticMarkup(createElement(ReportMarkdown, {
    text: `All checks passed.\n\n<details><summary>Verification</summary>\n\n${'Verified one additional system check carefully. '.repeat(20)}\n\n</details>`,
  }))
  assert.doesNotMatch(largeHtml, /<details open=""/)
  assert.match(largeHtml, />See more</)
})

test('Reader asks inline confirmation before deleting and Keep it cancels without deleting', async () => {
  const { mountView, passing, readViews, stillMotion } = await import('./view-draws.ts')
  readViews({
    'motion/react': { motion: stillMotion, AnimatePresence: passing, useReducedMotionConfig: () => true },
  })
  const { Reader } = await import('../src/features/reports/Reader.tsx')
  let deleted = 0
  const sample = report({
    id: 'run:del',
    title: 'Email follow-ups',
    body: 'Critical: Scotiabank download failed.\n\nNext: Rerun fincol.\n\nDetails.',
  })
  const mounted = await mountView(() => createElement(Reader, {
    report: sample,
    hasNextUnread: true,
    onNextUnread: () => {},
    onReply: () => {},
    onDelete: () => { deleted += 1 },
  }))
  try {
    type Node = typeof mounted.container
    const descendants = (node: Node): Node[] => [node, ...node.childNodes.flatMap(descendants)]
    const buttons = () => descendants(mounted.container).filter((n) => n.tagName === 'BUTTON')
    const byAttr = (name: string) => buttons().find((b) => name in b.attributes)
    const byText = (text: string) => buttons().find((b) => b.textContent.includes(text))

    // Initial render: full width, no "Critical" or "Useful" badge, no close button, Trash asks first.
    assert.ok(!mounted.container.textContent.includes('Delete this report?'))
    assert.ok(!descendants(mounted.container).some((n) => n.attributes['aria-label'] === 'Close the report'))
    assert.ok(byText('Next unread'))
    assert.ok(byText('Discuss'))
    assert.ok(byAttr('data-report-drive-delete'))

    // First Trash click asks inline without deleting.
    await mounted.change(() => byAttr('data-report-drive-delete')!.click())
    assert.equal(deleted, 0)
    assert.ok(mounted.container.textContent.includes('Delete this report?'))
    assert.ok(byAttr('data-report-drive-delete-confirm'))
    assert.ok(byText('Keep it'))

    // Keep it cancels without deleting and restores normal buttons.
    await mounted.change(() => byText('Keep it')!.click())
    assert.equal(deleted, 0)
    assert.ok(!mounted.container.textContent.includes('Delete this report?'))
    assert.ok(byAttr('data-report-drive-delete'))

    // Trash then Delete confirms deletion.
    await mounted.change(() => byAttr('data-report-drive-delete')!.click())
    await mounted.change(() => byAttr('data-report-drive-delete-confirm')!.click())
    assert.equal(deleted, 1)
  } finally {
    await mounted.unmount()
  }
})

