import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mountView } from '../../../ui/test/view-draws.ts'
import type { Motion, Room, Topic } from '../contract.ts'
import { deliver } from '../deliberation.ts'
import { buildClosingSummaryFromRoom, formatWrittenReport } from '../report-synthesis.ts'
import { RoomView } from '../window/RoomView.tsx'

const ids = ['a1111111', 'b2222222', 'c3333333'] as const
const [ada, bo, cy] = ids
const names = ['Ada', 'Bo', 'Cy'] as const

const browser = { ResizeObserver: class { observe() {} disconnect() {} }, HTMLDetailsElement: class {} }
const savedDescriptors = Object.keys(browser).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
beforeAll(() => {
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, value })
})
afterAll(() => {
  for (const [name, value] of savedDescriptors) {
    if (value) Object.defineProperty(globalThis, name, value)
    else Reflect.deleteProperty(globalThis, name)
  }
})

function toolRoom(override: Partial<Room> = {}): Room {
  return {
    id: '015b332d-da08-4a72-87f6-3446cd4476ae',
    revision: 10,
    title: 'Outreach conference',
    project: '',
    goal: 'Decide when to contact the counterparty, exact words to say, and what to defend',
    web: false,
    tools: true,
    createdAt: 1_000,
    minutes: 60,
    deadline: 3_601_000,
    status: 'completed',
    reportOnly: true,
    outputs: ['When to contact the counterparty', 'Exact words to say', 'What to defend'],
    members: ids.map((id, i) => ({
      id,
      name: names[i]!,
      project: '',
      engine: 'pi',
      model: 'test',
      effort: 'high',
      percent: 0,
      role: `Advisor ${i + 1}`,
      agenda: `Agenda ${i + 1}`,
      status: 'joined',
      opening: `Opening ${i + 1}`,
    })),
    entries: [],
    topics: [],
    motions: [],
    notebook: [],
    done: [],
    ...override,
  }
}

const render = (room: Room) => renderToStaticMarkup(<RoomView room={room} connected back={() => {}}/>)

async function mounted(tree: () => ReactNode, run: (page: Awaited<ReturnType<typeof mountView>>) => Promise<void>) {
  const page = await mountView(tree, true)
  try { await run(page) } finally { await page.unmount() }
}

const button = (page: Awaited<ReturnType<typeof mountView>>, label: string) => {
  const found = page.container.querySelectorAll('button').find(item => item.textContent.trimStart().startsWith(label))
  if (!found) throw Error(`No button starting with "${label}"`)
  return found
}

describe('report window rendering', () => {
  test('surfaces unanimous channel-mismatch artifact gap prominently, keeps record open, preserves exact voted wording, and leaves advice-only topics clean', async () => {
    const t1Text = deliver({
      kind: 'decision',
      answer: 'Send the outreach on Tuesday at 10:00 AM local time.',
      who: 'Primary tenant',
      when: 'Tuesday 10:00 AM',
      check: 'Shift 24 hours if inspection report is delayed.',
      fallback: 'Send one reminder Thursday noon.',
    })
    const t2Delivery = {
      kind: 'conversation' as const,
      channel: 'phone call',
      answer: 'Hi Jordan, do you have five minutes to talk about the June move-out timeline?',
      who: 'Primary tenant',
      when: 'Tuesday at 10:00 AM',
      reply: 'We need written confirmation by Friday.',
      fallback: 'Follow up in writing Thursday.',
    }
    const t2Text = `${deliver(t2Delivery)}\n\nFor texting instead of calling, keep it short, calm, and factual without debating over text.`
    const t3Delivery = {
      kind: 'advice' as const,
      answer: 'Hold firm on the June 30 move-out date and written confirmation.',
      avoid: 'Do not negotiate unagreed fees over text.',
      check: 'Any written counterproposal.',
    }
    const t3Text = deliver(t3Delivery)

    const room = toolRoom({
      topics: [
        { id: 'T1', title: 'When to contact the counterparty', owner: ada, concerns: ['G1'], status: 'decided', outcome: t1Text, format: 'decision' },
        { id: 'T2', title: 'Exact words to say', owner: bo, concerns: ['G2'], status: 'decided', outcome: t2Text, format: 'conversation' },
        { id: 'T3', title: 'What to defend', owner: cy, concerns: ['G3'], status: 'decided', outcome: t3Text, format: 'advice' },
      ],
      motions: [
        { id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: t1Text, rationale: 'Good window.', evidence: [], challenger: '', status: 'approved', votes: ids.map(by => ({ by, yes: true, reason: 'Yes' })) },
        { id: 'P2', version: 1, parents: [], author: bo, topic: 'T2', text: t2Text, delivery: t2Delivery, rationale: 'Direct ask.', evidence: [], challenger: '', status: 'approved', votes: ids.map(by => ({ by, yes: true, reason: 'Yes' })) },
        { id: 'P3', version: 1, parents: [], author: cy, topic: 'T3', text: t3Text, delivery: t3Delivery, rationale: 'Clear line.', evidence: [], challenger: '', status: 'approved', votes: ids.map(by => ({ by, yes: true, reason: 'Yes' })) },
      ],
      entries: [
        { id: 'e1', at: 2_000, by: 'user', kind: 'guide', text: 'Actually choose text over calling.' },
        { id: 'e2', at: 2_500, by: bo, kind: 'propose', topic: 'T2', motion: 'P2', text: t2Text },
        { id: 'e3', at: 3_000, by: cy, kind: 'vote', topic: 'T2', motion: 'P2', text: 'Yes: Agreed.' },
      ],
    })
    room.report = formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))

    const html = render(room)
    expect(html).toContain('Missing or unready artifacts')
    expect(html).toContain('Unanimous vote · artifact gap')
    expect(html).toContain('View guidance')
    // Record stays expanded automatically when a completed tool room has artifact gaps.
    expect(html).toContain('<details class="cr-owner-record" open="">')
    // Exact voted wording preserved verbatim.
    expect(html).toContain('Hi Jordan, do you have five minutes to talk about the June move-out timeline?')
    expect(html).toContain('Hold firm on the June 30 move-out date and written confirmation.')

    // Topics tab marks ONLY T2 with the unanimous artifact gap, never T1 or advice-only T3.
    await mounted(() => <RoomView room={room} connected back={() => {}}/>, async page => {
      await page.change(() => button(page, 'Topics').click())
      const t1Card = page.container.querySelector('[id="cr-topic-T1"]')!.textContent
      const t2Card = page.container.querySelector('[id="cr-topic-T2"]')!.textContent
      const t3Card = page.container.querySelector('[id="cr-topic-T3"]')!.textContent
      expect(t1Card).not.toContain('artifact gap')
      expect(t2Card).toContain('Unanimous · artifact gap')
      expect(t3Card).not.toContain('artifact gap')
    })
  })

  test('separates superseded-after-guidance prior wording and pre-vote drafts from adopted wording, and keeps missing ballots explicit', async () => {
    const oldPhone = 'Phone script: "Hi Jordan, do you have a minute to talk?"'
    const newDelivery = {
      kind: 'message' as const,
      channel: 'text',
      answer: 'Hi Jordan, could you confirm our June 30 move-out date in writing by Friday at 5 PM?',
      who: 'Primary tenant',
      when: 'Tuesday at 10:00 AM',
      fallback: 'Send one reminder Thursday noon.',
    }
    const newText = deliver(newDelivery)
    const topics: Topic[] = [
      { id: 'T1', title: 'Exact words to say', owner: ada, concerns: ['G1'], status: 'decided', outcome: newText, format: 'message', channel: 'text', reopenCount: 1 },
    ]
    const motions: Motion[] = [
      { id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: 'First rough pre-vote draft', rationale: 'Initial', evidence: [], challenger: '', status: 'superseded', votes: [] },
      { id: 'P2', version: 2, parents: ['P1'], author: ada, topic: 'T1', text: oldPhone, rationale: 'Phone pass', evidence: [], challenger: '', status: 'superseded', supersededReason: 'User switched to text over calling.', votes: ids.map(by => ({ by, yes: true, reason: 'Yes' })) },
      { id: 'P3', version: 3, parents: ['P2'], author: ada, topic: 'T1', text: newText, delivery: newDelivery, rationale: 'Copy-ready text.', evidence: [], challenger: '', status: 'approved', votes: [{ by: ada, yes: true, reason: 'Ready.' }, { by: bo, yes: true, reason: 'Clear.' }] },
    ]
    const room = toolRoom({ outputs: ['Exact words to say'], topics, motions, draft: 'Older unreviewed draft body' })
    room.report = formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))

    const html = render(room)
    expect(html).toContain('2 yes, 0 no · Missing ballot: Cy')
    expect(html).toContain('Proposed drafts (not adopted)')
    expect(html).toContain('Superseded draft · not adopted')
    expect(html).toContain('Superseded after guidance · inactive')
    expect(html).toContain('User switched to text over calling.')
    expect(html).toContain('Last draft (not final)')
    // Clean room with zero gaps folds the linked record under the report.
    expect(html).toContain('<details class="cr-owner-record"><summary>')

    await mounted(() => <RoomView room={room} connected back={() => {}}/>, async page => {
      await page.change(() => button(page, 'Topics').click())
      const t1Card = page.container.querySelector('[id="cr-topic-T1"]')!.textContent
      expect(t1Card).toContain('superseded after guidance')
      expect(t1Card).toContain('text')
    })
  })

  test('renders misleading placeholder gap prominently while keeping exact adopted wording intact', () => {
    const placeholderDelivery = {
      kind: 'message' as const,
      channel: 'text',
      answer: 'Hi Jordan, please confirm [insert exact date] by [TBD].',
      who: 'Primary tenant',
      when: 'Tuesday at 10:00 AM',
      fallback: 'Follow up Thursday.',
    }
    const text = deliver(placeholderDelivery)
    const room = toolRoom({
      goal: 'Exact text to send',
      outputs: ['Exact text to send'],
      topics: [{ id: 'T1', title: 'Exact text to send', owner: ada, concerns: ['G1'], status: 'decided', outcome: text, format: 'message', channel: 'text' }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text, delivery: placeholderDelivery, rationale: 'Draft.', evidence: [], challenger: '', status: 'approved', votes: ids.map(by => ({ by, yes: true, reason: 'Yes.' })) }],
    })
    room.report = formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))

    const html = render(room)
    expect(html).toContain('Missing or unready artifacts')
    expect(html).toContain('Unanimous vote · artifact gap')
    expect(html).toContain('[insert exact date]')
    expect(html).toContain('<details class="cr-owner-record" open="">')
  })

  test('legitimate advice-only room renders cleanly with no false gap callouts and folds the record', () => {
    const adviceDelivery = {
      kind: 'advice' as const,
      answer: 'Prioritize written confirmation of the exit date and deposit timeline.',
      avoid: 'Avoid informal side agreements without a written record.',
      check: 'Written counterproposal from the counterparty.',
    }
    const text = deliver(adviceDelivery)
    const room = toolRoom({
      goal: 'What to defend (advice only)',
      outputs: ['What to defend (advice only)'],
      topics: [{ id: 'T1', title: 'What to defend (advice only)', owner: ada, concerns: ['G1'], status: 'decided', outcome: text, format: 'advice' }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text, delivery: adviceDelivery, rationale: 'Focused boundaries.', evidence: [], challenger: '', status: 'approved', votes: ids.map(by => ({ by, yes: true, reason: 'Agreed.' })) }],
    })
    room.report = formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))

    const html = render(room)
    expect(html).not.toContain('Missing or unready artifacts')
    expect(html).not.toContain('Who:')
    expect(html).not.toContain('Fallback:')
    expect(html).toContain('<details class="cr-owner-record"><summary>')
  })

  test('report prompts require exact adopted wording, honest unanimous gaps, draft separation, and no hardcoded personal identifiers', () => {
    const officialPrompt = readFileSync(new URL('../../../packages/hobkin/src/prompts/conference-report.md', import.meta.url), 'utf8')
    const facilitatorPrompt = readFileSync(new URL('../prompts/facilitator.md', import.meta.url), 'utf8')
    const facilitatorReportSection = facilitatorPrompt.slice(facilitatorPrompt.indexOf('## report'))
    for (const prompt of [officialPrompt, facilitatorReportSection]) {
      expect(prompt).toContain('unanimous')
      expect(prompt).toContain('exact adopted wording verbatim')
      expect(prompt).toContain('unadopted drafts')
      expect(prompt).toContain('placeholder')
      expect(prompt).toContain('advice')
      expect(prompt).toContain('the user')
      expect(prompt).not.toMatch(/\/Users\/|file:\/\/|@[a-z0-9.-]+\.[a-z]{2,}/i)
    }
  })
})
