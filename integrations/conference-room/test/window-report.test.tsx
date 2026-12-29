import { afterAll, beforeAll, expect, test } from 'bun:test'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { mountView } from '../../../ui/test/view-draws.ts'
import type { Candidate, CreateRoom, OwnerAction, Room, Screen } from '../contract.ts'
import { ConferencePage } from '../window/ConferenceRoom.tsx'
import type { Watch } from '../window/model.ts'
import { agendaConcerns, coveringTopics, decisions, sources, topicProgress, topicQuestions, unresolved } from '../window/agenda.ts'
import { CreateConference } from '../window/CreateRoom.tsx'
import { RoomView } from '../window/RoomView.tsx'

const people = ['Ada', 'Bo', 'Cy']
const ids = ['a1111111', 'b2222222', 'c3333333'] as const
const concern = (question: string) => ({
  question, position: `Position on ${question}`, evidence: ['docs/plan.md:4'], challenge: `Objection to ${question}`, change: `A test of ${question}`,
})

function fixture(change: Partial<Room> = {}): Room {
  return {
    id: 'room', title: 'Release plan', goal: 'Pick a release plan', project: '', minutes: 30, web: false, createdAt: 1, deadline: 9_000,
    status: 'completed', revision: 9, done: [...ids], notebook: [], isolated: true, reportOnly: true,
    outputs: ['Which plan?'], extra: [{ by: ids[0], concern: concern('Rollback?') }],
    members: ids.map((id, i) => ({
      id, name: people[i]!, model: 'test', effort: 'low', project: '', engine: 'pi', status: 'joined', percent: 0,
      role: 'Reviewer', agenda: 'Review', notes: `PRIVATE ${id}`,
      dossier: { findings: `Findings by ${people[i]}`, concerns: [concern(['Cost?', 'Safety?', 'Naming?'][i]!)] },
    })),
    topics: [
      { id: 't1', title: 'Budget', owner: ids[0], concerns: ['G1', 'C1'], status: 'decided', outcome: 'Spend the smaller amount', evidence: ['https://example.invalid/costs'] },
      { id: 't2', title: 'Risk', owner: ids[1], concerns: ['C2', 'C4'], status: 'blocked', outcome: 'Needs a load test' },
    ],
    motions: [
      { id: 'm1', version: 1, parents: [], author: ids[0], text: 'Ship in two stages, exactly.', rationale: 'Smaller steps', evidence: ['e1', 'docs/plan.md:4'], challenger: ids[1], status: 'approved', votes: ids.map((by, i) => ({ by, yes: i < 2, reason: 'Because' })), topic: 't1' },
      { id: 'm2', version: 2, parents: [], author: ids[1], text: 'Rename it', rationale: 'Clarity', evidence: [], challenger: ids[2], status: 'deferred', votes: [] },
    ],
    entries: [
      { id: 'e1', at: 2, by: ids[0], kind: 'say', text: 'The cost is known.', topic: 't1' },
      { id: 'e2', at: 3, by: ids[1], kind: 'say', text: 'Still costly.', topic: 't1' },
      { id: 'e3', at: 4, by: ids[1], kind: 'say', text: 'Untested under load.', topic: 't2' },
    ],
    report: '# Ship in two stages\n\n| Stage | When |\n| --- | --- |\n| One | Now |\n\n<script>alert(1)</script>\n\n[bad](javascript:alert(1)) ![pixel](https://example.invalid/pixel.png)',
    reviews: ids.map((by, i) => ({ by, approved: i < 2, text: i < 2 ? 'Accurate' : 'Overstates the savings' })),
    ...change,
  }
}
const render = (room: Room) => renderToStaticMarkup(<RoomView room={room} connected back={() => {}}/>)
const inOrder = (html: string, words: string[]) => {
  const at = words.map(word => html.indexOf(word))
  expect(at).not.toContain(-1)
  expect(at).toEqual(at.toSorted((a, b) => a - b))
}

type Page = Awaited<ReturnType<typeof mountView>>
// The plain test page has neither of these browser classes.
const browser = { ResizeObserver: class { observe() {} disconnect() {} }, HTMLDetailsElement: class {} }
const before = Object.keys(browser).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
beforeAll(() => {
  for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, value })
})
afterAll(() => {
  for (const [name, value] of before) {
    if (value) Object.defineProperty(globalThis, name, value)
    else Reflect.deleteProperty(globalThis, name)
  }
})
async function mounted(tree: () => ReactNode, run: (page: Page) => Promise<void>) {
  const page = await mountView(tree, true)
  try { await run(page) } finally { await page.unmount() }
}
const buttons = (page: Page) => page.container.querySelectorAll('button')
const button = (page: Page, words: string) => {
  const found = buttons(page).find(item => item.textContent.trimStart().startsWith(words))
  if (!found) throw Error(`No button: ${words}. ${buttons(page).map(item => item.textContent).join(' | ')}`)
  return found
}

test('only archives have Delete; Keep and Escape do nothing; failure preserves the room and success returns to history', async () => {
  const target = fixture({id:'old', title:'January', status:'cancelled'})
  let rooms = [target, fixture({id:'other', title:'February'}), fixture({id:'paused', title:'March', status:'expired'})]
  const calls: unknown[] = []
  const update = Promise.withResolvers<void>()
  const watch: Watch = async (id, version) => {
    if (version === 'after') return new Promise<Screen>(() => {})
    if (version === 'before') await update.promise
    return {version: rooms.includes(target) ? 'before' : 'after', rooms, agents:[], room:rooms.find(r => r.id === id)}
  }
  const erase = async (request: unknown) => {
    calls.push(request)
    if (calls.length === 1) throw Error('Could not save the change')
    rooms = rooms.filter(room => room !== target)
    update.resolve()
  }
  await mounted(() => <ConferencePage watch={watch} erase={erase}/>, async page => {
    const proto = Object.getPrototypeOf(page.container)
    Object.assign(proto, { showModal() {}, close() {} })
    try {
      const tags = () => buttons(page).filter(b => b.getAttribute('aria-label')?.startsWith('Delete room:'))
      expect(tags().map(b => b.getAttribute('aria-label'))).toEqual(['Delete room: January', 'Delete room: February'])
      await page.change(() => tags()[0].click())
      expect(page.container.querySelectorAll('dialog')[0].textContent).toContain('January')
      await page.change(() => button(page, 'Keep room').click())
      expect(page.container.querySelectorAll('dialog')).toHaveLength(0)
      await page.change(() => tags()[0].click())
      await page.change(() => button(page, 'Keep room').press('Escape'))
      expect(page.container.querySelectorAll('dialog')).toHaveLength(0)
      expect(calls).toEqual([])
      await page.change(() => button(page, 'January').click())
      await page.change(() => button(page, 'Delete room').click())
      await page.change(() => button(page, 'Delete permanently').click())
      expect(page.container.textContent).toContain('Could not save the change')
      expect(rooms).toContain(target)
      await page.change(() => button(page, 'Delete permanently').click())
      expect(calls).toEqual(Array(2).fill({room:target.id, revision:target.revision, confirm:true}))
      expect(page.container.textContent).not.toContain('January')
      expect(page.container.textContent).toContain('February')
      expect(page.container.querySelectorAll('dialog')).toHaveLength(0)
    } finally {
      delete proto.showModal
      delete proto.close
    }
  })
})

test('the owner report leads a finished room as safe Markdown, then decisions, unresolved issues, sources and the audit', () => {
  const html = render(fixture())
  expect(html).toContain('data-lead="report"')
  expect(html).toContain('<table')
  expect(html).not.toContain('<script')
  expect(html).not.toContain('href="javascript:')
  expect(html).not.toContain('<img')
  inOrder(html, ['Owner report', 'Ship in two stages</h1>', '2 of 3 agents approved', 'Ship in two stages, exactly.', 'Unresolved', 'Needs a load test', 'Overstates the savings', 'Sources', 'https://example.invalid/costs', 'Audit and history', 'Activity log', 'Conference transcript'])
  expect(html).not.toContain('PRIVATE')
})

test('a legacy archive keeps its report, preparation notes and layout, with no agenda', () => {
  const { topics: _topics, isolated: _isolated, reportOnly: _reportOnly, reviews: _reviews, ...room } = fixture()
  const html = render(room)
  expect(html).not.toContain('data-lead')
  expect(html).toContain('Conference report')
  expect(html).toContain('<summary>Saved report</summary>')
  expect(html).toContain('PRIVATE')
  for (const words of ['Owner report', '>Topics', 'Report only', 'Fresh research']) expect(html).not.toContain(words)
  inOrder(html, ['Conference transcript', 'Conference report'])
})

test('an empty agenda is still a new room, and an unfinished one never presents its draft as the report', () => {
  const html = render(fixture({ topics: [], motions: [], report: undefined, reviews: [], draft: 'Early **draft**', status: 'cancelled' }))
  expect(html).toContain('Owner report')
  expect(html).toContain('No final report')
  expect(html).toContain('Draft, not final')
  expect(html).toContain('>Topics')
  expect(html).not.toContain('data-lead')
})

test('topics show progress, outcomes, linked proposals, objections and the questions no topic covers', () => mounted(() => <RoomView room={fixture()} connected back={() => {}}/>, async page => {
  await page.change(() => button(page, 'Topics').click())
  const text = page.container.textContent
  for (const words of ['1 of 2 settled', '1 blocked', 'Spend the smaller amount', 'Needs a load test', 'Findings by Ada', 'Objection to Cost?', 'A test of Cost?', 'Not on the agenda', 'Added by Ada']) expect(text).toContain(words)
  expect(text).not.toContain('PRIVATE')
  await page.change(() => button(page, 'Proposal 1').click())
  expect(page.container.textContent).toContain('Smaller steps')
  await page.change(() => button(page, 'Topic: Budget').click())
  expect(page.container.textContent).toContain('1 of 2 settled')
}))

test('dossiers and topics stay sealed until everyone has joined', () => mounted(() => <RoomView room={fixture({ deadline: undefined, status: 'inviting', report: undefined, motions: [], entries: [] })} connected back={() => {}}/>, async page => {
  await page.change(() => button(page, 'Topics').click())
  const text = page.container.textContent
  expect(text).toContain('once everyone joins')
  for (const words of ['Findings by', 'Objection to', 'Cost?', 'Budget', 'PRIVATE']) expect(text).not.toContain(words)
}))

test('a room where agents use tools shows openings, topics, votes and notes as they are posted, before everyone has joined', async () => {
  const waiting = fixture({
    tools: true, status: 'inviting', deadline: undefined, report: undefined, reviews: [], extra: undefined, motions: [], topics: [], isolated: false,
    notebook: [{ id: 'n1', by: ids[1], text: 'The permit ends in May', label: 'promising', source: 'permit.pdf', room: 'room' }],
    entries: [
      { id: 'e1', at: 2, by: ids[0], kind: 'join', text: 'Ada opens now' }, { id: 'e2', at: 3, by: ids[1], kind: 'note', text: 'The permit ends in May' },
      { id: 'e3', at: 4, by: 'system', agent: ids[1], working: true, kind: 'log', text: 'Join and open…' },
    ],
  })
  waiting.members = waiting.members.map((member, i) => i ? { ...member, status: 'invited', dossier: undefined }
    : { ...member, engine: 'antigravity', opening: 'Ada opens now', dossier: { findings: 'Ada opens now', concerns: [{ question: 'Cost?', position: '', evidence: [], challenge: '', change: '' }] } })
  await mounted(() => <RoomView room={waiting} connected back={() => {}}/>, async page => {
    expect(page.container.textContent).toContain('Ada opens now')
    expect(page.container.textContent).toContain('The permit ends in May')
    expect(page.container.textContent).toContain('1/3 joined')
    await page.change(() => button(page, 'Topics').click())
    for (const words of ['Openings and concerns', 'Cost?', 'Not joined yet', 'The Facilitator sets the topics']) expect(page.container.textContent).toContain(words)
    for (const words of ['sealed', 'Position', 'Would change it']) expect(page.container.textContent).not.toContain(words)
  })
  const html = render({ ...waiting, status: 'live', entries: [...waiting.entries,
    { id: 'e4', at: 5, by: 'facilitator', kind: 'agenda', text: '1. Budget · Ada' }, { id: 'e5', at: 6, by: ids[2], kind: 'vote', text: 'No: too costly' },
    { id: 'e6', at: 7, by: 'system', kind: 'log', working: true, text: 'Weighing the objections' }] })
  for (const words of ['1. Budget · Ada', 'No: too costly', 'Facilitator</strong> Weighing the objections…']) expect(html).toContain(words)
})

test('a report that arrives while the user watches waits for their press before it takes the lead', async () => {
  let room = fixture({ status: 'live', report: undefined })
  let draw = () => {}
  const { useState } = await import('react')
  function Live() {
    const [, set] = useState(0)
    draw = () => set(value => value + 1)
    return <RoomView room={room} connected back={() => {}}/>
  }
  await mounted(() => <Live/>, async page => {
    await page.change(() => { room = fixture(); draw() })
    expect(page.container.querySelector('[data-lead]')).toBeNull()
    await page.change(() => button(page, 'Read the report').click())
    expect(page.container.querySelector('[data-lead="report"]')).not.toBeNull()
    expect(page.container.textContent).toContain('Ship in two stages, exactly.')
    expect(buttons(page).some(item => item.textContent.startsWith('Read the report'))).toBe(false)
  })
})

test('the owner chooses between guidance and a new outcome; closed proposals list missing votes', async () => {
  const room = fixture({ tools: true, status: 'live', report: undefined })
  room.motions[0]!.votes.pop()
  const actions: OwnerAction[] = []
  await mounted(() => <RoomView room={room} connected back={() => {}} sendControl={async (_, action) => { actions.push(action) }}/>, async page => {
    const write = (text: string) => page.change(() => {
      const input = page.container.querySelector('textarea#cr-guide')!
      const props = Object.entries(input).find(([key]) => key.startsWith('__reactProps$'))![1] as { onChange(event: object): void }
      props.onChange({ currentTarget: { value: text } })
    })
    await write(' Test the fallback ')
    await page.change(() => button(page, 'Guide').click())
    await write(' Pick the rollout day ')
    await page.change(() => button(page, 'Add outcome').click())
    expect(actions).toEqual([{ type: 'guide', text: 'Test the fallback' }, { type: 'require', text: 'Pick the rollout day' }])
    await page.change(() => button(page, 'Proposals').click())
    expect(page.container.textContent).toContain('Missing ballot: Cy')
  })
})

test('the form asks for a brief and participants, and sends outcomes and report only when chosen', async () => {
  const agents: Candidate[] = ids.map((id, i) => ({ id, name: people[i]!, project: '', engine: 'pi', model: 'test', effort: 'low', percent: 0 }))
  const sent: CreateRoom[] = []
  await mounted(() => <CreateConference agents={agents} back={() => {}} connected submit={async input => { sent.push(input) }}/>, async page => {
    const field = (tag: string, words: string) => {
      const label = page.container.querySelectorAll('label').find(item => item.textContent.includes(words))
      const input = label?.querySelector(tag)
      if (!input) throw Error(`No field: ${words}`)
      return input
    }
    // React picks how it hears typing when it loads, which is before this plain page exists. Hand the field its change.
    const write = (input: object | null, words: string) => page.change(() => {
      const props = Object.entries(input ?? {}).find(([name]) => name.startsWith('__reactProps$'))?.[1] as { onChange?: (event: object) => void } | undefined
      if (!props?.onChange) throw Error(`Nothing to type “${words}” into`)
      props.onChange({ currentTarget: { value: words } })
    })
    await write(field('input', 'Title'), 'Release plan')
    await write(field('textarea', 'Goal'), 'Pick one')
    for (const name of people) await page.change(() => field('input', name).click())
    for (const name of people) {
      await write(page.container.querySelector(`input[aria-label="${name} role"]`), 'Reviewer')
      await write(page.container.querySelector(`textarea[aria-label="${name} agenda"]`), 'Check it')
    }
    await page.change(() => button(page, 'Start conference').click())
    expect(sent).toHaveLength(1)
    expect(sent[0]).toMatchObject({ title: 'Release plan', web: false })
    for (const words of ['Fresh research', 'Require database', 'Allow web access']) expect(page.container.textContent).not.toContain(words)
    expect(sent[0]).not.toHaveProperty('reportOnly')
    expect(page.container.textContent).toContain('Nothing starts until you ask')
    await page.change(() => field('input', 'Report only').click())
    expect(page.container.textContent).toContain('no suggested follow-up work')
    await write(field('input', 'Folder'), '/project')
    await write(field('textarea', 'Required outcomes'), 'First choice\n\n  Fallback plan  ')
    await page.change(() => button(page, 'Start conference').click())
    expect(Object.keys(sent[1]!).sort()).toEqual(['goal', 'invites', 'minutes', 'outputs', 'project', 'reportOnly', 'title', 'web'])
    expect(sent[1]).toMatchObject({project:'/project',reportOnly:true,outputs:['First choice','Fallback plan']})
  })
})

test('a report every agent approved folds the linked record under it, and an unfinished one opens it', () => {
  const reviews = ids.map(by => ({ by, approved: true, text: 'Accurate' }))
  expect(render(fixture({ reviews }))).toContain('<details class="cr-owner-record"><summary>')
  expect(render(fixture({ reviews: [], status: 'cancelled' }))).toContain('<details class="cr-owner-record" open="">')
})

test('the record is derived without inventing an outcome', () => {
  const room = fixture()
  expect(topicProgress(room)).toEqual({ total: 2, settled: 1, blocked: 1, deferred: 0 })
  expect(decisions(room).map(item => item.text)).toEqual(['Ship in two stages, exactly.'])
  expect(unresolved(room).map(item => item.text)).toEqual(['Needs a load test', 'Rename it', 'Overstates the savings'])
  expect(sources(room)).toEqual(['e1', 'docs/plan.md:4', 'https://example.invalid/costs'])
  expect(agendaConcerns(room).own.map(item => [item.id, item.by])).toEqual([['C1', ids[0]], ['C2', ids[1]], ['C3', ids[2]]])
  expect(agendaConcerns(room).added.map(item => [item.id, item.by])).toEqual([['C4', ids[0]]])
  expect(coveringTopics(room, 'C4').map(topic => topic.id)).toEqual(['t2'])
  expect(coveringTopics(room, 'C3')).toEqual([])
  expect(topicQuestions(room, room.topics![0]!).map(item => item.question)).toEqual(['Which plan?', 'Cost?'])
  const settled = fixture({ motions: [], topics: [{ id: 't', title: 'Name', owner: ids[0], concerns: [], status: 'resolved', outcome: 'Keep the name' }], reviews: [] })
  expect(decisions(settled)).toMatchObject([{ title: 'Name', text: 'Keep the name' }])
  expect(unresolved(settled)).toEqual([])
  const refused = fixture({ topics: [{ id: 't', title: 'Name', owner: ids[0], concerns: [], status: 'rejected', outcome: 'Rename it' }], motions: [] })
  expect(decisions(refused)).toMatchObject([{ status: 'Rejected', text: 'Rejected proposal: Rename it' }])
})
