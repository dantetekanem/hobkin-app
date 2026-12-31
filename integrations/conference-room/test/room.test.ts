import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RestrictedAgents, RestrictedGroup, RestrictedMember } from '#host/integration-contract.ts'
import type { CreateRoom, Seat } from '../contract.ts'
import { Coordinator } from '../coordinator.ts'
import { Journal } from '../journal.ts'
import { projectFixture } from './project-fixture.ts'

const dossier={findings:'Visual cue',concerns:[{question:'Which cue?',position:'Light',evidence:['room.test.ts:1'],change:'A better test',challenge:'No contrast'}]}
const project = projectFixture('room.test.ts')
const seats: (Seat & RestrictedMember)[] = ['director', 'dev', 'artist'].map(id => ({ id, project, engine: 'pi', model: 'test/model', effort: 'medium',
  name: id, role: id, percent: id === 'dev' ? 55 : 0, agenda: 'Check the evidence' }))
const input: CreateRoom = { title: 'One decision', project, goal: 'Choose the cue', web: false, minutes: 5,
  invites: seats.map(({ id, role, agenda }) => ({ id, role, agenda })) }

function session(approve = true, path = ':memory:', reportOnly = false) {
  const store = new Journal(path)
  const released = Promise.withResolvers<string>()
  const returns: unknown[] = []
  const firstVote = Promise.withResolvers<void>()
  const rest = Promise.withResolvers<void>()
  const openings: string[] = []
  const compacted: string[] = []
  const assignments: Parameters<NonNullable<RestrictedGroup['delegateReport']>>[0][] = []
  const group: RestrictedGroup = {
    delegateReport: async brief => { assignments.push(brief) },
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
        return reply({ type: 'opening', notes: `prep by ${id}`, text: `independent view ${id}`, source: 'room.test.ts:1', ...dossier })
      }
      expect(openings).toHaveLength(3)
      if (phase==='organize') return reply({type:'organize',groups:[{owner:'director',title:'Visual cue',concerns:['C1','C2','C3']}]})
      if (phase==='agenda') return reply({type:'agenda',split:[],add:[]})
      if (phase==='draft') return reply({type:'draft',summary:'A visual cue.', body:'## Contrast\n\nTest the lighting.'})
      if (phase==='review') return reply({type:'review',text:'Checked my original concerns.',approved:true})
      if (phase === 'propose') return reply({ type: 'propose', text: 'Use the light.', rationale: 'Visible cue.', evidence: ['room.test.ts:1'] })
      if (phase === 'say') return reply({ type: 'say', text: 'Check the contrast.',objection:false })
      if (phase === 'vote') {
        if (id === 'director') firstVote.resolve()
        else await Promise.race([rest.promise, new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once:true}))])
        return reply({ type: 'vote', yes: approve && id !== 'artist', reason: `ballot from ${id}` })
      }
      if (phase === 'done') {
        const next = !reportOnly && approve && id === 'dev' ? { decision: 1, step: 'Check the light contrast in my existing test.' } : null
        return reply({ type: 'done', text: 'Test the contrast.', next })
      }
      throw Error('Unexpected phase')
    },
  }
  const access: RestrictedAgents = { list: () => seats, subscribe: () => () => {}, reserve: async () => group }
  return { store, access, released, returns, firstVote, rest, compacted, group, assignments }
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
    expect(room.report).toContain('Test the lighting.')
    expect(room.report).toBe(room.draft)
    expect(coordinator.activity.read('dev').items.some(e => e.text.includes('Next in my chat:'))).toBe(true)
    expect(coordinator.activity.read('artist').items.some(e => e.text.includes('Next in my chat:'))).toBe(false)
    expect(returns).toEqual([{room: id, steps: [{id: 'dev', decision: 'Use the light.', step: 'Check the light contrast in my existing test.'}]}])
    await coordinator.close()
    coordinator = new Coordinator(new Journal(path), access)
    expect(returns).toHaveLength(1)
    expect(coordinator.activity.read('dev').items.some(e => e.text.includes('Next in my chat:'))).toBe(true)
  } finally { await coordinator.close(); rmSync(dir, {recursive:true}) }
})

test('one reporting agent gets the reviewed result, not the raw room, even for report-only; no replay', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'conference-report-'))
  const path = join(dir, 'rooms.sqlite')
  const { store, access, released, rest, returns, assignments } = session(true, path, true)
  let coordinator = new Coordinator(store, access)
  try {
    rest.resolve()
    const id = await coordinator.create({ ...input, reportOnly: true })
    await released.promise
    expect(assignments).toEqual([{
      room: id, title: input.title, goal: input.goal, outputs: [],
      perspectives: seats.map(({role,agenda}) => ({role,agenda})),
      reviewed: store.get(id).report!, asOf: expect.any(String),
    }])
    expect(assignments[0].reviewed).toContain('Use the light.')
    expect(assignments[0].reviewed).toContain('room.test.ts:1')
    expect(assignments[0].reviewed).toContain('artist (no)')
    expect(JSON.stringify(assignments)).not.toMatch(/prep by|ballot from director|independent view|\/other/)
    expect(returns).toEqual([undefined])
    await coordinator.close()
    coordinator = new Coordinator(new Journal(path), access)
    const snapshot = await coordinator.watch({ room: id })
    coordinator.remove({ room: id, revision: snapshot.room!.revision, confirm: true })
    expect(coordinator.activity.state().agentActivity).toEqual({})
    for (const seat of seats) expect(coordinator.activity.read(seat.id).items).toEqual([])
    await coordinator.close()
    coordinator = new Coordinator(new Journal(path), access)
    expect((await coordinator.watch({ room: id })).rooms).toEqual([])
    expect(coordinator.activity.state().agentActivity).toEqual({})
    expect(returns).toEqual([undefined])
    expect(assignments).toHaveLength(1)
  } finally { await coordinator.close(); rmSync(dir, {recursive:true}) }
})

test('an archived room cannot disappear between its final decision and agent release', async () => {
  const { store, access, group, rest, returns } = session(true, ':memory:', true)
  const writing = Promise.withResolvers<void>()
  const permit = Promise.withResolvers<void>()
  group.delegateReport = async () => { writing.resolve(); await permit.promise }
  const coordinator = new Coordinator(store, access)
  try {
    rest.resolve()
    const id = await coordinator.create({ ...input, reportOnly: true })
    await writing.promise
    const archived = store.get(id)
    expect(archived.status).toBe('completed')
    expect(() => coordinator.remove({room:id, revision:archived.revision, confirm:true})).toThrow(/agents return/i)
    expect(store.get(id)).toEqual(archived)
    expect(returns).toEqual([])
  } finally { permit.resolve(); await coordinator.close() }
})

test('a failed report handoff preserves the reviewed result and suppresses voluntary work',async()=>{
  const {store,access,released,rest,returns,group}=session()
  group.delegateReport = async () => { await Promise.resolve(); throw Error('private failure') }
  const coordinator=new Coordinator(store,access)
  try{
    rest.resolve()
    const id=await coordinator.create(input)
    await released.promise
    const snapshot=await coordinator.watch({room:id})
    expect(snapshot.room?.report).toContain('A visual cue')
    expect(snapshot.problem).toMatch(/could not start/)
    expect(snapshot.problem).not.toContain('private failure')
    expect(returns).toEqual([undefined])
    expect(snapshot.room?.members.every(s=>!s.notes)).toBe(true)
    // The fixture emits released inside group.release, before its promise settles.
    await new Promise<void>(resolve => setImmediate(resolve))
    coordinator.remove({ room:id, revision:snapshot.room!.revision, confirm:true })
    expect((await coordinator.watch({})).problem).toBeUndefined()
  }finally{await coordinator.close()}
})

test('a stale completed-research selection fails before invitation or provider use, never falling back to a new search', async () => {
  const { store, access, group, released } = session()
  const prepared = seats.map(s => ({ id:s.id, turn:1, sha256:'a'.repeat(64) }))
  let calls = 0
  group.ask = async () => { calls++; throw Error('No provider calls') }
  group.preparedOpening = async pins => {
    expect(pins).toEqual(prepared)
    throw Error('Completed research unavailable')
  }
  const coordinator = new Coordinator(store,access,()=>{},{readSources:async()=>({
    origin:'Authorized', reference:'', records:[{id:'1', text:'One record'}], prepared,
  })})
  try {
    await expect(coordinator.create({...input,requireSources:true,reportOnly:true})).rejects.toThrow(/completed research/i)
    await released.promise
    expect(calls).toBe(0)
    expect(store.list()).toEqual([])
  } finally {await coordinator.close()}
})

test('requested database access fails closed without the exact source, with no fallback calls or abandoned reservation', async()=>{
  const {store,access,released}=session()
  let calls=0
  const reserve=access.reserve
  access.reserve=async (project,ids,policy)=>{
    expect(policy).toEqual({isolated:true,reportOnly:true})
    const g=await reserve(project,ids,policy)
    g.ask=async()=>{calls++;throw Error('Unexpected')}
    return g
  }
  const coordinator=new Coordinator(store,access,()=>{},{readSources:async()=>undefined})
  try {
    await expect(coordinator.create({...input,requireSources:true,reportOnly:true,isolated:true})).rejects.toThrow(/source/i)
    await released.promise
    expect(calls).toBe(0)
    expect(store.list()).toEqual([])
  } finally {await coordinator.close()}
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
  const { store, access, released, returns, firstVote, assignments } = session()
  const coordinator = new Coordinator(store, access)
  try {
    const id = await coordinator.create(input)
    await firstVote.promise
    let screen = await coordinator.watch({room:id})
    while (!screen.room?.motions[0].votes.length) screen = await coordinator.watch({room:id,version:screen.version})
    await coordinator.control(id,{type:'cancel',confirm:true})
    expect(store.get(id).motions[0].votes).toHaveLength(1)
    expect(assignments).toHaveLength(0)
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
    store.agent(id,seat.id,{type:'ready',opening:'view',dossier})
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
