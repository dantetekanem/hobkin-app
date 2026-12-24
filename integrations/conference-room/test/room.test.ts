import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RestrictedAgents, RestrictedGroup } from '#host/integration-contract.ts'
import type { CreateRoom, Seat } from '../contract.ts'
import { Coordinator } from '../coordinator.ts'
import { Journal } from '../journal.ts'

const project = import.meta.dirname
const seats: Seat[] = ['director', 'dev', 'artist'].map(id => ({ id, project, engine: 'pi', model: 'test/model', effort: 'medium',
  name: id, role: id, percent: id === 'dev' ? 55 : 0, agenda: 'Check the evidence' }))
const input: CreateRoom = { title: 'One decision', project, goal: 'Choose the cue', web: false, minutes: 5,
  invites: seats.map(({ id, role, agenda }) => ({ id, role, agenda })) }

function session(approve = true, path = ':memory:') {
  const store = new Journal(path)
  const released = Promise.withResolvers<string>()
  const returns: unknown[] = []
  const firstVote = Promise.withResolvers<void>()
  const rest = Promise.withResolvers<void>()
  const openings: string[] = []
  const compacted: string[] = []
  const group: RestrictedGroup = {
    members: seats.map((seat, index) => ({ ...seat, project: [project, '', '/other'][index] })),
    release: async (text, followUp) => { returns.push(followUp); released.resolve(text) },
    compact: async (id, notes) => {
      expect(store.get(store.list()[0].id).members.find(m => m.id === id)?.notes).toBe(notes)
      compacted.push(id)
    },
    ask: async (id, _system, prompt, signal) => {
      const reply = (data: object) => ({ text: JSON.stringify(data), model: 'test/model', effort: 'medium' })
      const phase = JSON.parse(prompt.split('Allowed: ').at(-1) ?? '[]')[0].type
      if (phase === 'ack') return reply({ type: 'ack', files: ['room.test.ts'], focus: 'Check the evidence' })
      if (phase === 'opening') {
        expect(prompt).toContain('1: import')
        expect(prompt).not.toContain('independent view')
        openings.push(id)
        return reply({ type: 'opening', notes: `prep by ${id}`, text: `independent view ${id}`, source: 'room.test.ts:1' })
      }
      expect(openings).toHaveLength(3)
      if (phase === 'propose') return reply({ type: 'propose', text: 'Use the light.', rationale: 'Visible cue.', evidence: ['room.test.ts:1'] })
      if (phase === 'say') return reply({ type: 'say', text: 'Check the contrast.' })
      if (phase === 'vote') {
        if (id === 'director') firstVote.resolve()
        else await Promise.race([rest.promise, new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once:true}))])
        return reply({ type: 'vote', yes: approve && id !== 'artist', reason: `ballot from ${id}` })
      }
      if (phase === 'done') {
        const next = approve && id === 'dev' ? { decision: 1, step: 'Check the light contrast in my existing test.' } : null
        return reply({ type: 'done', text: 'Test the contrast.', next })
      }
      throw Error('Unexpected phase')
    },
  }
  const access: RestrictedAgents = { list: () => seats, subscribe: () => () => {}, reserve: async () => group }
  return { store, access, released, returns, firstVote, rest, compacted }
}

test('coordinator, real journal and research deliver one decision and retain a dissent', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conference-return-'))
  const path = join(dir, 'rooms.sqlite')
  const { store, access, released, returns, rest, compacted } = session(true, path)
  let coordinator = new Coordinator(store, access)
  try {
    rest.resolve()
    const id = await coordinator.create(input)
    const brief = await released.promise
    const room = store.get(id)
    expect(room.status).toBe('completed')
    expect(room.done).toHaveLength(3)
    expect(room.motions[0].status).toBe('approved')
    expect(room.notebook.filter(n => n.label === 'verified')).toHaveLength(3)
    expect(compacted).toEqual(['dev'])
    expect(brief).toContain('artist (no)')
    expect(brief).not.toContain('prep by')
    expect(room.report).toContain('Next in my chat: Check the light contrast')
    expect(coordinator.activity.read('dev').items.some(e => e.text.includes('Next in my chat:'))).toBe(true)
    expect(coordinator.activity.read('artist').items.some(e => e.text.includes('Next in my chat:'))).toBe(false)
    expect(returns).toEqual([{room: id, steps: [{id: 'dev', decision: 'Use the light.', step: 'Check the light contrast in my existing test.'}]}])
    await coordinator.close()
    coordinator = new Coordinator(new Journal(path), access)
    expect(returns).toHaveLength(1)
    expect(coordinator.activity.read('dev').items.some(e => e.text.includes('Next in my chat:'))).toBe(true)
  } finally { await coordinator.close(); rmSync(dir, {recursive:true}) }
})

test('a rejection can resolve the goal but does not assign a follow-up', async () => {
  const {store, access, released, returns, rest} = session(false)
  const coordinator = new Coordinator(store, access)
  try {
    rest.resolve()
    const id = await coordinator.create(input)
    await released.promise
    expect(store.get(id).status).toBe('completed')
    expect(returns).toEqual([undefined])
  } finally { await coordinator.close() }
})

test('stopping mid-vote preserves the owner ballot without returning it to other agents', async () => {
  const { store, access, released, returns, firstVote } = session()
  const coordinator = new Coordinator(store, access)
  try {
    const id = await coordinator.create(input)
    await firstVote.promise
    let screen = await coordinator.watch({room:id})
    while (!screen.room?.motions[0].votes.length) screen = await coordinator.watch({room:id,version:screen.version})
    await coordinator.control(id,{type:'cancel',confirm:true})
    expect(store.get(id).motions[0].votes).toHaveLength(1)
    expect(store.view(id,'dev').motions[0].votes).toHaveLength(0)
    expect(await released.promise).not.toContain('ballot from director')
    expect(returns).toEqual([undefined])
  } finally { await coordinator.close() }
})

test('recovering an overdue room leaves the archive readable and does not replay a call', async () => {
  let now = 0
  const store = new Journal(':memory:', () => now)
  const { id } = store.create(input, seats)
  for (const seat of seats) {
    store.agent(id,seat.id,{type:'ack'})
    store.agent(id,seat.id,{type:'prepare',notes:'ready'})
    if (seat.percent > 50) store.agent(id,seat.id,{type:'compact'})
    store.agent(id,seat.id,{type:'ready',opening:'view'})
  }
  for (const seat of seats) store.agent(id,seat.id,{type:'join'})
  now = 360_000
  const coordinator = new Coordinator(store, {list:()=>seats, subscribe:()=>()=>{}, reserve:async()=>{throw Error('No replay')}})
  try {
    const room = (await coordinator.watch({room:id})).room
    expect(room?.status).toBe('cancelled')
    expect(room?.entries.at(-2)?.kind).toBe('expire')
    expect(room?.entries.at(-1)?.text).toContain('restart')
  } finally { await coordinator.close() }
})
