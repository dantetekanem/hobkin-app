import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { Check } from 'typebox/value'
import type { ConferenceAgents, ConferenceMember, RestoredSwarmAgent, SwarmCandidate } from '#host/integration-contract.ts'
import { mountView } from '../../../ui/test/view-draws.ts'
import { notInvited, type Screen, type SwarmProposal } from '../contract.ts'
import { Coordinator } from '../coordinator.ts'
import { Journal } from '../journal.ts'
import { SwarmProposals } from '../swarm-proposals.ts'
import { swarmTools } from '../tools.ts'
import manifest from '../integration.ts'
import { ConferencePage } from '../window/ConferenceRoom.tsx'
import type { Watch } from '../window/model.ts'

const LEAD = 'deaf0123'
const main = { agent: '#main', id: 'call' }
const names = ['Ada', 'Bo', 'Cy', 'Di', 'Eve']
const candidate = (i: number, change: Partial<SwarmCandidate> = {}): SwarmCandidate => ({
  key: `k${i}`, parentId: 'main', name: names[i]!, role: 'worker', cwd: '/work', engine: i === 1 ? 'claude' : 'pi', model: 'test/model', effort: 'high',
  status: 'completed', task: `Task ${i}`, summary: `${names[i]} did part ${i}`, changedPaths: [`src/${i}.ts`], restorable: true, sessionKind: i === 1 ? 'claude' : 'pi', ...change,
})
const lost = candidate(3, { restorable: false, sessionKind: undefined, unrestorableReason: 'Its session file is gone.' })
const seat = (i: number) => ({ key: `k${i}`, role: `Role ${i}`, agenda: `Agenda ${i}` })
const request = { title: 'Merge plan', goal: 'Agree on one plan', outputs: ['The plan'], participants: [seat(0), seat(1), seat(2)] }

function setup(swarm: SwarmCandidate[] = [candidate(0), candidate(1), candidate(2), lost], path?: string) {
  const members: ConferenceMember[] = []
  const asked: string[] = []
  const restores: { parentId: string; keys: readonly string[] }[] = []
  let next = 0
  const restoreAll = async (keys: readonly string[]): Promise<RestoredSwarmAgent[]> => keys.map(key => {
    const from = swarm.find(agent => agent.key === key)!
    const id = (0xa0000000 + next++).toString(16)
    members.push({ id, name: from.name, project: '', engine: 'pi', model: from.model, effort: from.effort, state: 'waiting', percent: 0, turns: 1 })
    return { key, id, name: from.name }
  })
  const host = { restore: restoreAll }
  const access: ConferenceAgents = {
    list: () => members, subscribe: () => () => {},
    send: (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
    facilitate: async () => { throw Error('Nobody has joined') }, delegateReport: async () => { throw Error('There is no report') },
    listSwarm: async parentId => { asked.push(parentId); return swarm },
    restoreSwarm: async (parentId, keys) => { restores.push({ parentId, keys }); return host.restore(keys) },
  }
  const journal = new Journal(':memory:')
  const coordinator = new Coordinator(journal, { conference: access }, () => {}, { proposals: new SwarmProposals(path) })
  const [list, propose] = swarmTools(() => coordinator)
  const waiting = async () => (await coordinator.watch({})).proposals!
  return { coordinator, journal, members, asked, restores, host, restoreAll, list: list!, propose: propose!, waiting,
    call: async (args: object = request, run = main) => JSON.parse(await propose!.execute(args, run) as string) }
}

test('list_swarm says what each agent did and whether it can really come back', async () => {
  const { coordinator, list, asked } = setup()
  try {
    expect([list.name, list.agents]).toEqual(['list_swarm', ['main', 'durable']])
    const answer = JSON.parse(await list.execute({}, main) as string)
    expect(answer).toMatchObject({ parentId: 'main', total: 4, restorableCount: 3, canProposeConference: true })
    expect(answer.agents[1]).toEqual({ key: 'k1', name: 'Bo', engine: 'claude', model: 'test/model', effort: 'high', status: 'completed',
      summary: 'Bo did part 1', changedPaths: ['src/1.ts'], restorable: true, sessionKind: 'claude' })
    expect(answer.agents[3]).toMatchObject({ restorable: false, unrestorableReason: 'Its session file is gone.' })
    await list.execute({}, { ...main, agent: `hobkin:${LEAD}:7` })
    await list.execute({ agent: `durable:${LEAD}` }, main)
    await list.execute({ agent: 'main' }, { ...main, agent: `hobkin:${LEAD}:7` })
    expect(asked).toEqual(['main', LEAD, LEAD, 'main'])
    await expect(list.execute({}, { ...main, agent: 'job:background' })).rejects.toThrow('Only the main chat')
    await expect(list.execute({ agent: '../else' }, main)).rejects.toThrow('Name main')
  } finally { await coordinator.close() }
})

test('an agent whose session type is unknown does not count toward the three', async () => {
  const { coordinator, list } = setup([candidate(0), candidate(1), candidate(2, { sessionKind: undefined })])
  try {
    const answer = JSON.parse(await list.execute({}, main) as string)
    expect(answer).toMatchObject({ restorableCount: 2, canProposeConference: false })
    expect(answer.agents[2]).toMatchObject({ restorable: false, unrestorableReason: 'Its session type could not be verified.' })
  } finally { await coordinator.close() }
})

test('fewer than three, unknown, repeated or lost agents make no proposal', async () => {
  const { coordinator, propose, waiting, restores } = setup()
  try {
    expect(Check(propose.parameters, request)).toBe(true)
    expect(Check(propose.parameters, { ...request, participants: request.participants.slice(1) })).toBe(false)
    expect(Check(propose.parameters, { ...request, web: true })).toBe(false)
    const refuse = async (participants: object[], reason: string | RegExp) =>
      expect(propose.execute({ ...request, participants }, main)).rejects.toThrow(reason)
    await refuse([seat(0), seat(1)], 'at least 3 restorable agents')
    await refuse([seat(0), seat(1), seat(3)], /Di \(k3\): Its session file is gone\. No proposal/)
    await refuse([seat(0), seat(1), seat(2), seat(3)], 'Its session file is gone.')
    await refuse([seat(0), seat(1), { ...seat(2), key: 'nobody' }], 'nobody: not in this swarm')
    await refuse([seat(0), seat(1), seat(1)], 'distinct')
    await expect(propose.execute({ ...request, project: '/no/such/folder' }, main)).rejects.toThrow('does not exist')
    expect(await waiting()).toEqual([])
    expect(restores).toEqual([])
  } finally { await coordinator.close() }
})

test('a proposal waits in the screen with everyone accounted for, and brings nobody back', async () => {
  const { coordinator, call, waiting, restores, members } = setup([candidate(0), candidate(1), candidate(2), lost, candidate(4)])
  try {
    const before = await coordinator.watch({})
    const notified = coordinator.watch({ version: before.version })
    const answer = await call()
    expect(answer).toMatchObject({ status: 'pending', title: 'Merge plan', note: 'Pending user approval in Conference Room. No agents were respawned yet.' })
    expect((await notified).proposals).toHaveLength(1)
    const [proposal] = await waiting()
    expect(proposal).toMatchObject({ id: answer.proposalId, parentId: 'main', goal: 'Agree on one plan', outputs: ['The plan'], reportOnly: false, minutes: 180, project: '', status: 'pending' })
    expect(proposal!.participants[1]).toEqual({ key: 'k1', name: 'Bo', role: 'Role 1', agenda: 'Agenda 1', engine: 'claude', model: 'test/model', effort: 'high',
      sessionKind: 'claude', summary: 'Bo did part 1', changedPaths: ['src/1.ts'] })
    expect(proposal!.excluded.map(agent => [agent.key, agent.reason])).toEqual([['k3', 'Its session file is gone.'], ['k4', notInvited]])
    expect([restores, members, (await coordinator.watch({})).rooms]).toEqual([[], [], []])
  } finally { await coordinator.close() }
})

test('approval restores exactly those agents once and seats them in a live room', async () => {
  const { coordinator, call, waiting, restores, host, restoreAll } = setup()
  try {
    const { proposalId } = await call({ ...request, reportOnly: true, minutes: 45 })
    const gate = Promise.withResolvers<void>()
    // The host may answer in any order. Each agent must still get its own role.
    host.restore = async keys => { await gate.promise; return (await restoreAll(keys)).reverse() }
    await expect(coordinator.approveSwarm(proposalId, false as never)).rejects.toThrow('Confirm')
    const first = coordinator.approveSwarm(proposalId, true)
    await expect(coordinator.approveSwarm(proposalId, true)).rejects.toThrow('already starting')
    expect(() => coordinator.dismissSwarm(proposalId)).toThrow('already starting')
    expect(coordinator.hasSessions).toBe(true)
    gate.resolve()
    const { roomId, agents } = await first
    const { room, proposals } = await coordinator.watch({ room: roomId })
    expect(room).toMatchObject({ title: 'Merge plan', goal: 'Agree on one plan', outputs: ['The plan'], reportOnly: true, minutes: 45, tools: true, status: 'inviting' })
    expect(room!.members.map(({ id, name, role, agenda }) => ({ id, name, role, agenda }))).toEqual(
      [0, 1, 2].map(i => ({ id: agents.find(agent => agent.key === `k${i}`)!.id, name: names[i]!, role: `Role ${i}`, agenda: `Agenda ${i}` })))
    expect(proposals).toEqual([])
    await expect(coordinator.approveSwarm(proposalId, true)).rejects.toThrow('already approved')
    expect(() => coordinator.dismissSwarm(proposalId)).toThrow('already approved')
    expect(restores).toEqual([{ parentId: 'main', keys: ['k0', 'k1', 'k2'] }])
    expect(await waiting()).toEqual([])
  } finally { await coordinator.close() }
})

test('a session that vanished before approval opens no room and leaves the proposal to retry or dismiss', async () => {
  const { coordinator, call, waiting, host, restoreAll } = setup()
  try {
    const { proposalId } = await call()
    host.restore = async () => { throw Error('Bo’s session file is gone.') }
    await expect(coordinator.approveSwarm(proposalId, true)).rejects.toThrow('Bo’s session file is gone.')
    expect((await coordinator.watch({})).rooms).toEqual([])
    host.restore = async keys => (await restoreAll(keys)).slice(1)
    await expect(coordinator.approveSwarm(proposalId, true)).rejects.toThrow('Not every agent')
    expect((await coordinator.watch({})).rooms).toEqual([])
    expect((await waiting()).map(proposal => proposal.id)).toEqual([proposalId])
    expect(coordinator.hasSessions).toBe(false)
  } finally { await coordinator.close() }
})

test('a room that could not open after the restore is retried with the same agents, not copies', async () => {
  const { coordinator, journal, call, restores, members } = setup()
  try {
    const { proposalId } = await call()
    const create = journal.create.bind(journal)
    journal.create = () => { throw Error('Disk full') }
    await expect(coordinator.approveSwarm(proposalId, true)).rejects.toThrow('Disk full')
    journal.create = create
    const { roomId, agents } = await coordinator.approveSwarm(proposalId, true)
    expect(restores).toHaveLength(1)
    expect(members).toHaveLength(3)
    expect((await coordinator.watch({ room: roomId })).room!.members.map(member => member.id)).toEqual(agents.map(agent => agent.id))
  } finally { await coordinator.close() }
})

test('dismissing discards the proposal without a restore or a room', async () => {
  const { coordinator, call, waiting, restores } = setup()
  try {
    const { proposalId } = await call()
    coordinator.dismissSwarm(proposalId)
    expect(await waiting()).toEqual([])
    await expect(coordinator.approveSwarm(proposalId, true)).rejects.toThrow('already dismissed')
    expect(() => coordinator.dismissSwarm('missing')).toThrow('no longer exists')
    expect(restores).toEqual([])
    expect((await coordinator.watch({})).rooms).toEqual([])
  } finally { await coordinator.close() }
})

test('proposals survive a restart in a private file, keep the latest 20 and set a damaged file aside', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'swarm-proposals-'))
  const path = join(folder, 'swarm-proposals.json')
  try {
    const first = setup(undefined, path)
    const { proposalId } = await first.call()
    await first.coordinator.close()
    expect(statSync(path).mode & 0o777).toBe(0o600)
    const second = setup(undefined, path)
    expect((await second.waiting()).map(proposal => proposal.id)).toEqual([proposalId])
    const { roomId } = await second.coordinator.approveSwarm(proposalId, true)
    await second.coordinator.close()
    const store = new SwarmProposals(path)
    expect(store.get(proposalId)).toMatchObject({ status: 'approved', roomId })
    expect(() => store.markApproved(proposalId, 'other')).toThrow('already approved')
    const sample = store.get(proposalId)!
    for (let i = 0; i < 25; i++) store.create({ ...sample, id: `p${i}`, status: 'pending' })
    expect(new SwarmProposals(path).list().map(proposal => proposal.id)).toEqual(Array.from({ length: 20 }, (_, i) => `p${24 - i}`))
    expect(readdirSync(folder)).toEqual(['swarm-proposals.json'])
    writeFileSync(path, '{ broken')
    expect(new SwarmProposals(path).list()).toEqual([])
    expect(existsSync(path)).toBe(false)
    expect(readFileSync(`${path}.unreadable`, 'utf8')).toBe('{ broken')
  } finally { rmSync(folder, { recursive: true, force: true }) }
})

test('only the window can approve or dismiss, and approval needs its confirmation', () => {
  const { 'conference-room.approve-swarm': approve, 'conference-room.dismiss-swarm': dismiss } = manifest.commands
  expect([approve.privateWindow, dismiss.privateWindow]).toEqual([true, true])
  expect(Check(approve.args, { proposal: 'p' })).toBe(false)
  expect(Check(approve.args, { proposal: 'p', confirm: true })).toBe(true)
  expect(Check(dismiss.args, { proposal: 'p' })).toBe(true)
})

const shown: SwarmProposal = {
  id: 'p1', parentId: LEAD, title: 'Merge plan', goal: 'Agree on one plan', outputs: ['The plan'], reportOnly: false, minutes: 180, project: '', createdAt: 1, status: 'pending',
  participants: [0, 1, 2].map(i => { const { key, name, model, effort, summary, changedPaths } = candidate(i); const kind = i === 1 ? 'claude' as const : 'pi' as const
    return { ...seat(i), key, name, model, effort, summary, changedPaths, engine: kind, sessionKind: kind } }),
  excluded: [{ key: 'k3', name: 'Di', engine: 'pi', summary: '', reason: 'Its session file is gone.' }, { key: 'k4', name: 'Eve', engine: 'pi', summary: '', reason: notInvited }],
}
const lead = { id: LEAD, name: 'Lead', project: '', model: 'test', effort: 'low', engine: 'pi' as const, percent: 0 }

async function page(swarm: { approve: () => Promise<{ proposalId: string; roomId: string; agents: [] }>; dismiss: () => Promise<void> }, run: (view: Awaited<ReturnType<typeof mountView>>, press: (words: string) => Promise<void>) => Promise<void>) {
  const rooms: (string | undefined)[] = []
  const watch: Watch = async (room, version) => {
    if (version) return new Promise<Screen>(() => {})
    rooms.push(room)
    return { version: 'v', agents: [lead], rooms: [], proposals: [shown] }
  }
  const view = await mountView(() => createElement(ConferencePage, { watch, erase: async () => {}, swarm }), true)
  const press = async (words: string) => {
    const button = view.container.querySelectorAll('button').find(item => item.textContent === words)
    if (!button) throw Error(`No button: ${words}`)
    await view.change(() => button.click())
  }
  try { await run(view, press) } finally { await view.unmount() }
  return rooms
}

test('the card shows who comes back, their work and who cannot, then opens the approved room', async () => {
  let approvals = 0
  const answer = Promise.withResolvers<{ proposalId: string; roomId: string; agents: [] }>()
  const rooms = await page({ approve: () => { approvals++; return answer.promise }, dismiss: async () => {} }, async (view, press) => {
    const text = () => view.container.textContent
    for (const words of ['Proposed by Lead', 'Merge plan', 'Agree on one plan', 'The plan', 'Ada did part 0', '1 file changed', 'src/1.ts', 'test/model · high', 'Pi session', 'Claude session', 'Role 2', 'Agenda 2',
      'Not restorable (excluded) 1', 'Its session file is gone.', 'Restorable, not invited 1']) expect(text()).toContain(words)
    await press('Approve & start conference')
    expect(text()).toContain('Restoring sessions…')
    await press('Restoring sessions…')
    expect(approvals).toBe(1)
    await view.change(() => answer.resolve({ proposalId: 'p1', roomId: 'new-room', agents: [] }))
  })
  expect(rooms).toEqual([undefined, 'new-room', undefined])
})

test('a failed approval says why in the card, which can still be dismissed', async () => {
  let dismissed = 0
  const rooms = await page({ approve: async () => { throw Error('Bo’s session file is gone.') }, dismiss: async () => { dismissed++ } }, async (view, press) => {
    await press('Approve & start conference')
    expect(view.container.querySelector('[role="alert"]')?.textContent).toBe('Bo’s session file is gone.')
    await press('Dismiss')
    expect(dismissed).toBe(1)
  })
  expect(rooms).toEqual([undefined])
})
