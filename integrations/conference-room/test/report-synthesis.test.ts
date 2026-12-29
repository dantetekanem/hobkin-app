import { describe, expect, test } from 'bun:test'
import type { Entry, Motion, Room, Topic } from '../contract.ts'
import { deliver } from '../deliberation.ts'
import {
  auditRoomReport,
  buildAfterReportBrief,
  buildClosingSummaryFromRoom,
  formatWrittenReport,
} from '../report-synthesis.ts'

const memberIds = ['a1111111', 'b2222222', 'c3333333'] as const
const [ada, bo, cy] = memberIds
const memberNames = ['Ada', 'Bo', 'Cy'] as const

function baseRoom(override: Partial<Room> = {}): Room {
  return {
    id: '015b332d-da08-4a72-87f6-3446cd4476ae',
    revision: 12,
    title: 'Outreach strategy',
    project: '',
    goal: 'Decide when to contact the counterparty, exact words to say, and what to defend',
    web: false,
    tools: true,
    createdAt: 1_000,
    minutes: 60,
    deadline: 3_601_000,
    status: 'completed',
    outputs: ['When to contact the counterparty', 'Exact words to say', 'What to defend'],
    reportOnly: true,
    members: memberIds.map((id, i) => ({
      id,
      name: memberNames[i]!,
      project: '',
      engine: 'pi',
      model: 'test',
      effort: 'high',
      percent: 10,
      role: `Advisor ${i + 1}`,
      agenda: `Perspective ${i + 1}`,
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

const unanimousVotes = (reason = 'Endorsed.') => memberIds.map(by => ({ by, yes: true, reason }))

describe('report synthesis: channel change and omission despite unanimity', () => {
  test('unanimous phone script + texting advice after switching to text over calling surfaces missing copy-ready text while preserving voted wording verbatim', () => {
    const t1Text = deliver({
      kind: 'decision',
      answer: 'Send the outreach on Tuesday between 10:00 AM and 12:00 PM local time.',
      who: 'Primary tenant',
      when: 'Tuesday 10:00-12:00 local time',
      check: 'If the inspection summary arrives late, shift by 24 hours.',
      fallback: 'Send one short follow-up on Thursday at 10:00 AM.',
    })
    const t2Delivery = {
      kind: 'conversation' as const,
      channel: 'phone call',
      answer: 'Hi Jordan, do you have five minutes to talk about the June move-out timeline?',
      who: 'Primary tenant',
      when: 'Tuesday at 10:00 AM',
      reply: 'We need written confirmation of the move-out date before Friday.',
      fallback: 'Follow up in writing on Thursday.',
    }
    const t2Body = 'For texting instead of calling, keep the message short, calm, and factual, state the deadline clearly, and avoid debating details over SMS.'
    const t2Text = `${deliver(t2Delivery)}\n\n${t2Body}`
    const t3Delivery = {
      kind: 'advice' as const,
      answer: 'Hold firm on the June 30 end date and written confirmation. Offer flexibility only on walkthrough scheduling.',
      avoid: 'Do not negotiate unagreed fees or waive deposit rights in casual replies.',
      check: 'A written counterproposal altering the notice period or deposit terms.',
    }
    const t3Text = deliver(t3Delivery)

    const topics: Topic[] = [
      { id: 'T1', title: 'When to contact the counterparty', summary: 'When to contact the counterparty', owner: ada, concerns: ['G1'], status: 'decided', outcome: t1Text, format: 'decision' },
      { id: 'T2', title: 'Exact words to say', summary: 'Exact words to say', owner: bo, concerns: ['G2'], status: 'decided', outcome: t2Text, format: 'conversation' },
      { id: 'T3', title: 'What to defend', summary: 'What to defend', owner: cy, concerns: ['G3'], status: 'decided', outcome: t3Text, format: 'advice' },
    ]
    const motions: Motion[] = [
      { id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: t1Text, rationale: 'Tuesday morning maximizes response speed.', evidence: ['calendar-notes.md:4'], challenger: '', status: 'approved', votes: unanimousVotes('Timing works.') },
      { id: 'P2', version: 1, parents: [], author: bo, topic: 'T2', text: t2Text, delivery: t2Delivery, rationale: 'Covers the main ask clearly.', evidence: ['lease-terms.md:12'], challenger: '', status: 'approved', votes: unanimousVotes('Yes, and if texting just say "Hi Jordan, confirming June 30."') },
      { id: 'P3', version: 1, parents: [], author: cy, topic: 'T3', text: t3Text, delivery: t3Delivery, rationale: 'Protects core rights without escalating.', evidence: ['lease-terms.md:18'], challenger: '', status: 'approved', votes: unanimousVotes('Clear boundaries.') },
    ]
    const entries: Entry[] = [
      { id: 'e1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: t1Text },
      { id: 'e2', at: 2_500, by: cy, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes: Timing works.' },
      { id: 'e3', at: 3_000, by: 'user', kind: 'guide', text: 'Actually I choose text over calling.' },
      { id: 'e4', at: 3_500, by: bo, kind: 'propose', topic: 'T2', motion: 'P2', text: t2Text },
      { id: 'e5', at: 4_000, by: cy, kind: 'vote', topic: 'T2', motion: 'P2', text: 'Yes: Agreed.' },
      { id: 'e6', at: 4_500, by: cy, kind: 'propose', topic: 'T3', motion: 'P3', text: t3Text },
      { id: 'e7', at: 5_000, by: ada, kind: 'vote', topic: 'T3', motion: 'P3', text: 'Yes: Clear boundaries.' },
    ]
    const room = baseRoom({ topics, motions, entries })

    const audit = auditRoomReport(room)
    expect(audit.partial).toBe(true)
    expect(audit.hasIncompleteArtifacts).toBe(true)
    expect(audit.topics[0]!.gaps).toEqual([])
    expect(audit.topics[2]!.gaps).toEqual([])
    expect(audit.topics[1]!.unanimous).toBe(true)
    expect(audit.topics[1]!.gaps.length).toBeGreaterThan(0)
    expect(audit.topics[1]!.gaps[0]).toMatchObject({
      topicId: 'T2',
      kind: 'channel_mismatch_missing_artifact',
      unanimous: true,
      guidanceEntryId: 'e3',
    })

    const closing = buildClosingSummaryFromRoom(room)
    expect(closing).not.toContain('All 3 topics are settled.')
    expect(closing).toContain('missing or unready artifacts')

    const written = formatWrittenReport(room, '', closing)
    expect(written).toContain('**Partial result.**')
    expect(written).toContain('## Missing or unready artifacts')
    expect(written).toContain('despite unanimous vote')
    // Exact adopted wording preserved verbatim (never rewritten or silently replaced).
    expect(written).toContain(t1Text)
    expect(written).toContain(t2Text)
    expect(written).toContain(t3Text)
    // Legitimate advice-only T3 does not invent Who/When/Fallback fields.
    const t3Section = written.slice(written.indexOf('## T3 · What to defend'), written.indexOf('## Ballot reasons'))
    expect(t3Section).not.toContain('Who:')
    expect(t3Section).not.toContain('Fallback:')

    const brief = buildAfterReportBrief(room)
    expect(brief).toContain('## User guidance (chronological)')
    expect(brief).toContain('Actually I choose text over calling.')
    expect(brief).toContain('after T1 settled; before T2, T3 voted')
    expect(brief).toContain('## Artifact and completeness gaps')
    expect(brief).toContain('unanimous vote, 3 yes / 0 no')
    expect(brief).toContain('Adopted wording (voted verbatim — preserve exactly):')
    expect(brief).toContain('Ballot reasons (commentary only — NOT adopted wording):')
    expect(brief).toContain(t2Text)
  })

  test('archived unstructured room with phone script + texting advice after channel switch is also caught despite unanimity', () => {
    const legacyT2Text = [
      'Phone script: "Hi Jordan, do you have five minutes to talk about the renewal?"',
      'For texting instead of calling, keep the message short, calm, and factual, state the Friday deadline, and avoid debating over text.',
    ].join('\n\n')
    const room = baseRoom({
      outputs: ['Exact words to say'],
      goal: 'Exact words to say to the counterparty',
      topics: [{ id: 'T1', title: 'Exact words to say', owner: ada, concerns: ['G1'], status: 'decided', outcome: legacyT2Text }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: legacyT2Text, rationale: 'Covers both.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() }],
      entries: [
        { id: 'g1', at: 1_500, by: 'user', kind: 'guide', text: 'I decided to text instead of calling.' },
        { id: 'p1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: legacyT2Text },
        { id: 'v1', at: 2_500, by: cy, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes: Endorsed.' },
      ],
    })

    const audit = auditRoomReport(room)
    expect(audit.partial).toBe(true)
    expect(audit.hasIncompleteArtifacts).toBe(true)
    expect(audit.topics[0]!.gaps).toMatchObject([{ kind: 'channel_mismatch_missing_artifact', unanimous: true }])
    const written = formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))
    expect(written).toContain('**Partial result.**')
    expect(written).toContain(legacyT2Text)
  })

  test('general channel change works in reverse (switching from email to phone call) and clears when copy-ready wording matches active channel', () => {
    const emailDelivery = {
      kind: 'message' as const,
      channel: 'email',
      subject: 'Project timeline confirmation',
      answer: 'Hi Sam, writing to confirm whether Friday at 3 PM works for the handoff. Please reply by Wednesday.',
      who: 'Lead coordinator',
      when: 'Monday at 9:00 AM',
      fallback: 'Follow up Thursday morning.',
    }
    const emailText = deliver(emailDelivery)
    const mismatchedRoom = baseRoom({
      goal: 'Exact words to contact the vendor',
      outputs: ['Exact words to contact the vendor'],
      topics: [{ id: 'T1', title: 'Exact words to contact the vendor', owner: ada, concerns: ['G1'], status: 'decided', outcome: emailText, format: 'message', channel: 'email' }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: emailText, delivery: emailDelivery, rationale: 'Written trail.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() }],
      entries: [
        { id: 'e1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: emailText },
        { id: 'e2', at: 2_500, by: cy, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes.' },
        { id: 'e3', at: 3_000, by: 'user', kind: 'guide', text: 'Switch from email to a phone call instead.' },
      ],
    })
    const mismatchAudit = auditRoomReport(mismatchedRoom)
    expect(mismatchAudit.hasIncompleteArtifacts).toBe(true)
    expect(mismatchAudit.topics[0]!.gaps[0]).toMatchObject({ kind: 'superseded_by_guidance', guidanceEntryId: 'e3', unanimous: true })

    // When the room actually approves copy-ready text matching the chosen channel, zero gaps are raised.
    const textDelivery = {
      kind: 'message' as const,
      channel: 'text',
      answer: 'Hi Jordan, checking in on our June 30 move-out date. Could you confirm in writing by Friday at 5 PM?',
      who: 'Primary tenant',
      when: 'Tuesday at 10:00 AM',
      reply: 'I prefer keeping dates in writing so we share the same record.',
      fallback: 'Send one short reminder text Thursday at noon.',
    }
    const textBody = 'Keep follow-up texts concise and avoid debating extra charges over SMS.'
    const validText = `${deliver(textDelivery)}\n\n${textBody}`
    const cleanRoom = baseRoom({
      goal: 'Exact words to contact the counterparty',
      outputs: ['Exact words to contact the counterparty'],
      topics: [{ id: 'T1', title: 'Exact words to contact the counterparty', owner: ada, concerns: ['G1'], status: 'decided', outcome: validText, format: 'message', channel: 'text' }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: validText, delivery: textDelivery, rationale: 'Copy-ready SMS.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() }],
      entries: [
        { id: 'g1', at: 1_500, by: 'user', kind: 'guide', text: 'Choose text over calling.' },
        { id: 'p1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: validText },
        { id: 'v1', at: 2_500, by: cy, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes.' },
      ],
    })
    const cleanAudit = auditRoomReport(cleanRoom)
    expect(cleanAudit.hasGaps).toBe(false)
    expect(cleanAudit.partial).toBe(false)
    expect(buildClosingSummaryFromRoom(cleanRoom)).toContain('One decision approved.')
  })

  test('omission despite unanimity when adopted wording gives advice/talking points instead of requested copy-ready wording', () => {
    const adviceOnlyBody = 'Keep the message short, calm, and polite. Explain the schedule constraint and ask them to confirm by Friday.'
    const room = baseRoom({
      goal: 'Draft a copy-ready email to the supplier',
      outputs: ['Draft a copy-ready email to the supplier'],
      topics: [{ id: 'T1', title: 'Draft a copy-ready email to the supplier', owner: ada, concerns: ['G1'], status: 'decided', outcome: adviceOnlyBody }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: adviceOnlyBody, rationale: 'Simple guidance.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() }],
      entries: [
        { id: 'p1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: adviceOnlyBody },
        { id: 'v1', at: 2_500, by: cy, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes.' },
      ],
    })
    const audit = auditRoomReport(room)
    expect(audit.partial).toBe(true)
    expect(audit.topics[0]!.gaps).toMatchObject([{ kind: 'missing_copy_ready_wording', unanimous: true }])
    expect(formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))).toContain('**Partial result.**')
  })
})

describe('report synthesis: misleading placeholders and legitimate advice-only requests', () => {
  test('surfaces misleading placeholders and vague timing while ignoring Markdown links and short personalization slots', () => {
    const placeholderText = deliver({
      kind: 'message',
      channel: 'email',
      subject: '[Insert subject line]',
      answer: 'Hi Jordan, please confirm [TBD] by {{deadline}} or see rationale for exact wording.',
      who: 'Coordinator',
      when: 'when ready',
      fallback: 'Follow up Friday.',
    })
    const badRoom = baseRoom({
      goal: 'When to email and exact email wording',
      outputs: ['When to email and exact email wording'],
      topics: [{ id: 'T1', title: 'When to email and exact email wording', owner: ada, concerns: ['G1'], status: 'decided', outcome: placeholderText, format: 'message', channel: 'email' }],
      motions: [{
        id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: placeholderText,
        delivery: { kind: 'message', channel: 'email', subject: '[Insert subject line]', answer: 'Hi Jordan, please confirm [TBD] by {{deadline}} or see rationale for exact wording.', who: 'Coordinator', when: 'when ready', fallback: 'Follow up Friday.' },
        rationale: 'Draft outline.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes(),
      }],
    })
    const badAudit = auditRoomReport(badRoom)
    expect(badAudit.hasIncompleteArtifacts).toBe(true)
    expect(badAudit.topics[0]!.gaps.some(g => g.kind === 'misleading_placeholder')).toBe(true)
    expect(buildAfterReportBrief(badRoom)).toContain('## Artifact and completeness gaps')

    // Markdown links, numeric citations, and a single [Name] slot inside real copy-ready prose must NOT trigger false alarms.
    const cleanDelivery = {
      kind: 'message' as const,
      channel: 'email',
      subject: 'Confirming June 30 schedule',
      answer: 'Hi [Name], per [1] and our [schedule guide](https://example.invalid/guide), can you confirm June 30 at 2 PM in writing by Friday?',
      who: 'Coordinator',
      when: 'Tuesday at 10:00 AM',
      fallback: 'Send one reminder on Thursday morning.',
    }
    const cleanText = deliver(cleanDelivery)
    const cleanRoom = baseRoom({
      goal: 'Exact email to send',
      outputs: ['Exact email to send'],
      topics: [{ id: 'T1', title: 'Exact email to send', owner: ada, concerns: ['G1'], status: 'decided', outcome: cleanText, format: 'message', channel: 'email' }],
      motions: [{ id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: cleanText, delivery: cleanDelivery, rationale: 'Complete.', evidence: ['https://example.invalid/guide'], challenger: '', status: 'approved', votes: unanimousVotes() }],
    })
    expect(auditRoomReport(cleanRoom).hasGaps).toBe(false)
  })

  test('legitimate advice-only requests pass cleanly without missing-script alarms or invented Who/When/Fallback labels', () => {
    const d1 = {
      kind: 'advice' as const,
      answer: 'Focus on written notice dates and return of the full security deposit; stay flexible on walkthrough timing.',
      avoid: 'Do not argue about past maintenance tickets during the exit negotiation.',
      check: 'Any written claim deducting normal wear and tear.',
    }
    const d2 = {
      kind: 'advice' as const,
      answer: 'Keep tone neutral and factual; summarize agreements in writing after any exchange.',
      avoid: 'Avoid open-ended commitments before receiving written confirmation.',
      check: 'A request to extend occupancy past June 30.',
    }
    const room = baseRoom({
      goal: 'Advise on boundaries and approach (advice only, no script needed)',
      outputs: ['What to defend', 'High-level approach (advice only, no script)'],
      topics: [
        { id: 'T1', title: 'What to defend', owner: ada, concerns: ['G1'], status: 'decided', outcome: deliver(d1), format: 'advice' },
        { id: 'T2', title: 'High-level approach (advice only, no script)', owner: bo, concerns: ['G2'], status: 'decided', outcome: deliver(d2), format: 'advice' },
      ],
      motions: [
        { id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: deliver(d1), delivery: d1, rationale: 'Core priorities.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() },
        { id: 'P2', version: 1, parents: [], author: bo, topic: 'T2', text: deliver(d2), delivery: d2, rationale: 'Low friction.', evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() },
      ],
    })
    const audit = auditRoomReport(room)
    expect(audit.hasGaps).toBe(false)
    expect(audit.partial).toBe(false)
    expect(audit.topics.every(ts => ts.spec.adviceOnly && !ts.spec.needsWording)).toBe(true)

    const closing = buildClosingSummaryFromRoom(room)
    expect(closing).toContain('All 2 topics are settled.')
    const written = formatWrittenReport(room, '', closing)
    expect(written).not.toContain('Partial result')
    expect(written).not.toContain('Missing or unready artifacts')
    expect(written).not.toContain('Who:')
    expect(written).not.toContain('Fallback:')
    const brief = buildAfterReportBrief(room)
    expect(brief).toContain('Advice / boundaries / strategy (verbatim script not requested)')
    expect(brief).not.toContain('Artifact and completeness gaps')
  })
})

describe('report synthesis: proposed drafts vs voted wording, ballots, rationale, and byte limits', () => {
  test('distinguishes superseded-after-guidance prior votes, pre-vote revisions, rejected/deferred/withdrawn drafts, missing ballots, and winning-version-only rationale', () => {
    const oldPhone = deliver({
      kind: 'conversation',
      channel: 'phone call',
      answer: 'Hi Jordan, do you have a minute to talk about the schedule?',
      who: 'Tenant',
      when: 'Tuesday at 10 AM',
      reply: 'We need written confirmation.',
      fallback: 'Email Thursday.',
    })
    const newTextDelivery = {
      kind: 'message' as const,
      channel: 'text',
      answer: 'Hi Jordan, can you confirm our June 30 move-out date in writing by Friday at 5 PM?',
      who: 'Tenant',
      when: 'Tuesday at 10 AM',
      reply: 'I prefer confirming dates in writing so we both have the same record.',
      fallback: 'Send one short reminder text Thursday at noon.',
    }
    const newText = deliver(newTextDelivery)
    const rejectedText = deliver({
      kind: 'decision',
      answer: 'Wait until next month before sending notice.',
      who: 'Tenant',
      when: 'Next month',
      check: 'Lease deadline.',
      fallback: 'Send immediately.',
    })
    const withdrawnText = 'Draft never voted on because a correction remained open.'

    const room = baseRoom({
      outputs: ['Exact words to say', 'Escalation timing', 'Deposit checklist'],
      topics: [
        { id: 'T1', title: 'Exact words to say', owner: ada, concerns: ['G1'], status: 'decided', outcome: newText, format: 'message', channel: 'text', reopenCount: 1 },
        { id: 'T2', title: 'Escalation timing', owner: bo, concerns: ['G2'], status: 'rejected', outcome: rejectedText, format: 'decision' },
        { id: 'T3', title: 'Deposit checklist', owner: cy, concerns: ['G3'], status: 'blocked', outcome: 'Correction unresolved. No vote taken.\nAda: Missing statutory return window.' },
      ],
      motions: [
        { id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: oldPhone, rationale: 'STALE_PHONE_RATIONALE_MUST_NOT_BE_WINNING', evidence: [], challenger: '', status: 'superseded', supersededReason: 'User switched from calling to text.', votes: unanimousVotes('Phone seemed fine earlier.') },
        { id: 'P2', version: 2, parents: ['P1'], author: ada, topic: 'T1', text: newText, delivery: newTextDelivery, rationale: 'WINNING_TEXT_RATIONALE', evidence: ['notice-rule.md:9'], challenger: '', status: 'approved', votes: [{ by: ada, yes: true, reason: 'Matches text channel.' }, { by: bo, yes: true, reason: 'Clear and direct.' }] },
        { id: 'P3', version: 1, parents: [], author: bo, topic: 'T2', text: rejectedText, rationale: 'Too risky.', evidence: [], challenger: '', status: 'rejected', votes: [{ by: ada, yes: false, reason: 'Misses notice deadline.' }, { by: bo, yes: true, reason: 'More prep time.' }, { by: cy, yes: false, reason: 'Deadline cannot slip.' }] },
        { id: 'P4', version: 1, parents: [], author: cy, topic: 'T3', text: withdrawnText, rationale: 'Initial checklist.', evidence: [], challenger: '', status: 'withdrawn', votes: [] },
      ],
      entries: [
        { id: 'e1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: oldPhone },
        { id: 'e2', at: 2_200, by: cy, kind: 'vote', topic: 'T1', motion: 'P1', text: 'Yes: Phone seemed fine earlier.' },
        { id: 'e3', at: 2_500, by: 'user', kind: 'guide', text: 'Use text instead of calling.' },
        { id: 'e4', at: 2_600, by: 'facilitator', kind: 'reopen', topic: 'T1', motion: 'P1', text: 'Reopened T1 for text channel.' },
        { id: 'e5', at: 3_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P2', text: newText },
        { id: 'e6', at: 3_200, by: 'facilitator', kind: 'close', topic: 'T1', motion: 'P2', text: 'Counted without a ballot from Cy.' },
      ],
    })

    const audit = auditRoomReport(room)
    // T1 is approved with missing ballot Cy -> NEVER unanimous!
    expect(audit.topics[0]!.adopted).toBe(true)
    expect(audit.topics[0]!.unanimous).toBe(false)
    expect(audit.topics[0]!.missing).toBe('Missing ballot: Cy')
    expect(audit.topics[0]!.gaps).toEqual([])
    expect(audit.topics[1]!.wordingKind).toBe('proposed_draft')
    expect(audit.topics[2]!.wordingKind).toBe('blocked')

    const written = formatWrittenReport(room, '', buildClosingSummaryFromRoom(room))
    expect(written).toContain('approved · 2 yes, 0 no · Missing ballot: Cy')
    expect(written).toContain('rejected · 1 yes, 2 no · Proposed draft (not adopted)')
    expect(written).toContain('blocked · No approved decision')
    expect(written).toContain('<details><summary>Proposed drafts (not adopted)</summary>')
    expect(written).toContain('Superseded after guidance (no longer active)')
    expect(written).toContain('Reason superseded: User switched from calling to text.')
    expect(written).toContain('Withdrawn draft (not voted)')
    // Winning-version-only rationale in Reasons and sources.
    expect(written).toContain('WINNING_TEXT_RATIONALE')
    expect(written).not.toContain('STALE_PHONE_RATIONALE_MUST_NOT_BE_WINNING')

    const brief = buildAfterReportBrief(room)
    expect(brief).toContain('Vote: approved (2 yes, 0 no)')
    expect(brief).not.toContain('2 yes, 0 no, unanimous')
    expect(brief).toContain('Missing ballot: Cy')
    expect(brief).toContain('Proposed draft (rejected — NOT adopted):')
    expect(brief).toContain('No approved decision (blocked):')
    expect(brief).toContain('Unadopted proposed drafts and superseded wording on this topic')
    expect(brief).toContain('WINNING_TEXT_RATIONALE')
    expect(brief).not.toContain('STALE_PHONE_RATIONALE_MUST_NOT_BE_WINNING')
  })

  test('afterReportBrief never lets a huge early outcome evict chronological user guidance, gap warnings, or later votes within 180 KB', () => {
    const hugeOutcome = 'Early plan detail: ' + 'z'.repeat(130_000)
    const latePhone = 'Phone script: "Hi Jordan, do you have five minutes to talk about the schedule?"\n\nKeep texting brief and polite.'
    const topics: Topic[] = [
      { id: 'T1', title: 'Background decision', owner: ada, concerns: ['G1'], status: 'decided', outcome: hugeOutcome },
      { id: 'T2', title: 'Exact words to say', owner: bo, concerns: ['G2'], status: 'decided', outcome: latePhone },
    ]
    const motions: Motion[] = [
      { id: 'P1', version: 1, parents: [], author: ada, topic: 'T1', text: hugeOutcome, rationale: 'Long rationale ' + 'r'.repeat(3000), evidence: [], challenger: '', status: 'approved', votes: unanimousVotes() },
      { id: 'P2', version: 1, parents: [], author: bo, topic: 'T2', text: latePhone, rationale: 'Late rationale.', evidence: [], challenger: '', status: 'approved', votes: [{ by: ada, yes: true, reason: 'Yes' }, { by: bo, yes: true, reason: 'Yes' }] },
    ]
    const entries: Entry[] = [
      { id: 'g1', at: 1_500, by: 'user', kind: 'guide', text: 'Switch from calling to text message.' },
      { id: 'p1', at: 2_000, by: ada, kind: 'propose', topic: 'T1', motion: 'P1', text: hugeOutcome },
      { id: 'p2', at: 3_000, by: bo, kind: 'propose', topic: 'T2', motion: 'P2', text: latePhone },
    ]
    const room = baseRoom({ outputs: ['Background decision', 'Exact words to say'], topics, motions, entries })
    const brief = buildAfterReportBrief(room, 180_000)
    expect(Buffer.byteLength(brief, 'utf8')).toBeLessThanOrEqual(180_000)
    expect(brief).toContain('## User guidance (chronological)')
    expect(brief).toContain('Switch from calling to text message.')
    expect(brief).toContain('## Artifact and completeness gaps')
    expect(brief).toContain('## T2 · Exact words to say (decided)')
    expect(brief).toContain('Missing ballot: Cy')
    expect(brief).toContain('Late rationale.')
  })
})
