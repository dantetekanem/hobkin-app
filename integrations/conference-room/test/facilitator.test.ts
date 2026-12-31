import { expect, test } from 'bun:test'
import type { RestrictedGroup, RestrictedMember } from '#host/integration-contract.ts'
import type { Member, Room, SeatAction, SystemAction } from '../contract.ts'
import { facilitate, type Floor } from '../facilitator.ts'
import { Journal } from '../journal.ts'
import { Library } from '../research.ts'
import { projectFixture } from './project-fixture.ts'

const concern = {question:'Which cue?',position:'Light',evidence:['study'],challenge:'Cost?',change:'New data'}
const dossier = {findings:'Study',concerns:[concern]}
const agent: Member & RestrictedMember = { id: 'a', role: 'Story', name: 'Director', project: projectFixture('protocol.test.ts'), engine: 'pi', model: 'a/b', effort: 'medium', percent: 51, agenda: 'Look at the camera.', status: 'invited' }
function fixture() {
  const events: string[] = []
  const logs: SystemAction[] = []
  const room: Room = { id: 'one', title: 'Design', goal: 'Assess the opening', project: agent.project, web: false, createdAt: 0, minutes: 180, revision: 1, status: 'inviting', members: [{...agent}], entries: [], motions: [], notebook: [], done: [] }
  const controller = new AbortController()
  const calls: string[] = []
  const group: RestrictedGroup = { members: [agent], release: async () => {}, compact: async () => { events.push('compact-context') },
    ask: async (_, _system, prompt) => {
      calls.push(prompt)
      const content = calls.length === 1 ? {type:'ack', files:['protocol.test.ts'],focus:'test response'} : {type:'opening',notes:'private',text:'start',source:'protocol.test.ts:1',...dossier}
      return { text:JSON.stringify(content),model:'a/b',effort:'medium' }
    } }
  return { calls, events, logs, room, controller, group, ports: { get: () => room, view: () => room, submit: (_: string, action: SeatAction) => {
    events.push(action.type)
    if (action.type === 'join') controller.abort()
    return room
  }, system: (action: SystemAction) => { logs.push(action); return room }, signal: controller.signal, group, library: Library.open(room.project, false) } }
}

test('a participant reads project material independently and saves notes before context compaction', async () => {
  const { events, calls, logs, ports } = fixture()
  await facilitate(ports).catch(() => ports.signal.throwIfAborted()).catch(() => {})
  expect(events).toEqual(['ack', 'prepare', 'compact-context', 'compact', 'ready', 'join'])
  expect(calls).toHaveLength(2)
  expect(calls[1]).toContain('import { expect, test }')
  const steps = logs.filter(e => e.type === 'log' && e.agent === agent.id)
  expect(steps.some(e => e.type === 'log' && !e.working && e.text.includes('protocol.test.ts'))).toBe(true)
  expect(JSON.stringify(steps)).not.toMatch(/private|import \{|a\/b/)
})

test('a guided invitation resumes without compacting or acknowledging a prepared seat again', async () => {
  const { room, ports, group, events } = fixture()
  room.members[0] = {...agent,status:'preparing',notes:'remember',compacted:true}
  group.ask = async () => ({text:JSON.stringify({type:'opening',notes:'existing',text:'position',source:'unverified',...dossier}),model:'a/b',effort:'medium'})
  await expect(facilitate(ports)).rejects.toThrow()
  expect(events).toEqual(['ready','join'])
})

test('neither a cancellation during an answer nor malformed output grants a new action', async () => {
  const { events, controller, group, ports } = fixture()
  group.ask = async () => { controller.abort(); return {text:'{"type":"ack","files":[],"focus":"Read"}',model:'a/b',effort:'medium'} }
  await expect(facilitate(ports)).rejects.toThrow()
  expect(events).toEqual([])
  const next = fixture()
  let count = 0
  next.group.ask = async () => { count++; return {text:'{"type":"cancel","confirm":true}',model:'a/b',effort:'medium'} }
  await expect(facilitate(next.ports)).rejects.toThrow()
  expect(next.events).toEqual([])
  expect(count).toBe(2)
})

const motion = (text: string, parents: string[] = []) => ({type:'propose', text, rationale:`Because ${text}`, evidence:['uncertain'], parents})
const answer = { type:'say', objection:false, text:'Address the contrast before shipping.' }
const yes = { type:'vote', yes:true, reason:'Clear direction.' }
const done = { type:'done', text:'Implementation checks can follow.' }
const more = {type:'raise',concern:{...concern,question:'Which fallback works without color?'}}

function live(reply: (allowed: string[], id: string, room: Room, prompt: string) => object) {
  const store = new Journal(':memory:')
  const seats = ['a','b','c'].map(id => ({...agent,id,percent:0}))
  const { id } = store.create({title:'Opening', goal:'Choose a cue.', project:'', minutes:30, web:false, invites:seats}, seats)
  for (const m of seats) {
    store.agent(id,m.id,{type:'ack'})
    store.agent(id,m.id,{type:'prepare',notes:`private-${m.id}`})
    store.agent(id,m.id,{type:'ready',opening:'Use a visual cue.',dossier})
  }
  for (const m of seats) store.agent(id,m.id,{type:'join'})
  store.agent(id,'a',{type:'organize',groups:[{title:'Cue',owner:'a',concerns:['C1','C2','C3']}]})
  for (const s of seats) store.agent(id,s.id,{type:'agenda',split:[],add:[]})
  const controller = new AbortController()
  const waits: number[] = []
  const floor: Floor = {
    get:() => store.get(id), view:by => store.view(id,by), submit:(by,action) => store.agent(id,by,action),
    system:action => store.system(id,action), signal:controller.signal, library:Library.open('',false),
    pace:async ms => { waits.push(ms) },
    group:{members:seats, compact:async () => {}, release:async () => {}, ask:async (by,_system,prompt) => {
      const allowed = JSON.parse(prompt.split('Allowed: ').at(-1)!).map((shape: {type:string}) => shape.type)
      const data = allowed[0]==='draft'?{type:'draft',summary:'Our decision',body:'## Contrast\\n\\nUse the cue.'}:
        allowed[0]==='review'?{type:'review',approved:true,text:'Checked.'}:reply(allowed,by,store.get(id),prompt)
      const text = JSON.stringify(data)
      return {text, model:'a/b', effort:'medium'}
    }},
  }
  return {floor, waits, controller, close:() => store.close()}
}

test('a malformed first proposal gets a narrow repair, then the next joined chair drafts without losing any ballots', async () => {
  const drafts:string[] = []
  const {floor,close} = live((allowed,id,room,prompt) => {
    if (!room.motions.length) {
      drafts.push(id)
      if (id === 'a') {
        if (drafts.length === 2) {
          expect(allowed).toEqual(['propose','observation'])
          expect(prompt).toContain('evidence')
          expect(prompt).toContain('duplicate')
          expect(prompt).not.toContain('private draft')
          expect(prompt).not.toContain('You may first request')
        }
        return {...motion('private draft'),evidence:['x','x']}
      }
      return motion('Use the lantern')
    }
    return allowed.includes('vote') ? yes : allowed.includes('done') ? done : answer
  })
  try {
    await facilitate(floor)
    const result = floor.get()
    expect(drafts).toEqual(['a','a','b'])
    expect(result.status).toBe('completed')
    expect(result.motions.map(m => m.author)).toEqual(['b'])
    expect(result.motions[0].votes.map(v => v.by).sort()).toEqual(['a','b','c'])
    expect(JSON.stringify(result)).not.toContain('private draft')
  } finally { close() }
})

test('no fabricated decision and no repeated circuit if nobody supplies a valid initial proposal', async () => {
  const calls:string[] = []
  const {floor,close} = live((_allowed,id) => { calls.push(id); return {type:'ack'} })
  try {
    await expect(facilitate(floor)).rejects.toThrow(/valid response/)
    expect(calls).toEqual(['a','a','b','b','c','c'])
    expect(floor.get().motions).toEqual([])
    expect(floor.get().done).toEqual([])
  } finally { close() }
})

test('a provider failure or cancellation is not an invalid draft and never changes the chair', async () => {
  for (const aborted of [false,true]) {
    const {floor,controller,close} = live(() => answer)
    const calls:string[] = []
    floor.group.ask = async id => { calls.push(id); if (aborted) controller.abort(); throw Error('Provider unavailable') }
    try {
      await expect(facilitate(floor)).rejects.toThrow(/Provider unavailable/)
      expect(calls).toEqual(['a'])
    } finally { close() }
  }
})

test('one amendment then a real vote, with activity visible before every provider call', async () => {
  const observed: [string, string | undefined, boolean | undefined][] = []
  const {floor,close} = live((allowed, id, room, prompt) => {
    const log = room.entries.at(-1)!
    observed.push([id, log.agent, log.working])
    expect(prompt).not.toContain('"kind":"log"')
    if (allowed.includes('propose') && room.motions.length<2) return motion(`Choice ${room.motions.length}`)
    if (allowed.includes('vote')) return id === 'c' ? {...yes,yes:false} : yes
    return allowed.includes('done') ? done : answer
  })
  try {
    await facilitate(floor)
    const room = floor.get()
    expect(room.status).toBe('completed')
    expect(room.motions.map(m => m.status)).toEqual(['superseded','approved'])
    expect(room.motions[1].votes.map(v => v.yes)).toEqual([true,true,false])
    expect(observed.every(([id,agent,working]) => agent === id && working)).toBe(true)
  } finally { close() }
})

test('a newly raised question needs its own outcome, and an evidence gap stays visible in the report', async () => {
  const {floor,close}=live((allowed,id,room,prompt)=>{
    if(allowed[0]==='done') return id==='a'&&room.topics?.length===1?more:done
    if(allowed[0]==='vote') return yes
    if(!room.motions.length)return motion('Use light')
    if(allowed[0]==='propose'){
      expect(prompt).toContain(more.concern.question)
      return {type:'observation',status:'blocked',text:'No accessible preview',evidence:['Manual inspection unavailable']}
    }
    return answer
  })
  try {
    await facilitate(floor)
    expect(floor.get().topics?.map(t=>t.status)).toEqual(['decided','blocked'])
    expect(floor.get().report).toContain('Partial result')
    expect(floor.get().report).toContain('No accessible preview')
  } finally { close() }
})

test('a separate decision after approval cannot take the approval as a parent', async () => {
  const {floor,close} = live((allowed,id,room) => {
    if (allowed.includes('done')) return id === 'c' && room.motions.length === 1 ? more : done
    if (allowed.includes('vote')) return yes
    if (!room.motions.length) return motion('Use light')
    if (room.motions.at(-1)?.status === 'approved') return motion('Fallback to shape',[room.motions[0].id])
    return answer
  })
  try {
    await facilitate(floor)
    const {motions} = floor.get()
    expect(motions.map(m => m.status)).toEqual(['approved','approved'])
    expect(motions[1].parents).toEqual([])
  } finally { close() }
})

test('a draft repeating an approval is repaired before publication, not counted as a new decision', async () => {
  let drafts = 0
  const {floor,close} = live((allowed,id,room) => {
    if (allowed.includes('done')) return id === 'a' && !drafts ? more : done
    if (allowed.includes('vote')) return yes
    if (!room.motions.length) return motion('Use light')
    if (allowed[0]==='propose') return !drafts++ ? motion(' USE  LIGHT ', [room.motions[0].id]):motion('Add a second cue')
    return answer
  })
  try {
    await facilitate(floor)
    expect(drafts).toBe(2)
    expect(floor.get().motions.map(m=>m.text)).toEqual(['Use light','Add a second cue'])
    expect(floor.get().status).toBe('completed')
  } finally { close() }
})

test('research findings are saved once, attributed and available in subsequent prompts', async () => {
  const finding = {label:'promising', text:'Triangles remain distinct.', source:'guide:8'}
  const {floor,close} = live((allowed,_id,room,prompt) => {
    if (!room.motions.length) return motion('Use light')
    if (allowed.includes('vote')) {
      expect(JSON.parse(prompt.split('\n')[0]).notebook[0]).toMatchObject(finding)
      return yes
    }
    return allowed.includes('done') ? done : {...answer,finding}
  })
  try {
    await facilitate(floor)
    expect(floor.get().notebook).toHaveLength(1)
    expect(floor.get().notebook[0]).toMatchObject({...finding,by:'b'})
  } finally { close() }
})

test('cancellation during pacing and expiry while getting the room fence further dispatches', async () => {
  for (const expire of [false,true]) {
    let fenced = false
    const {floor,close,controller} = live((allowed,id,room) => {
      if (fenced) throw Error('Unexpected provider dispatch')
      if (!room.motions.length) return motion('Use light')
      if (allowed.includes('vote')) return yes
      return {...answer,objection:id==='b'}
    })
    floor.pace = async () => {
      fenced = true
      if (expire) {
        const snapshot = floor.get()
        floor.get = () => ({...snapshot, deadline:Date.now()})
      } else controller.abort()
    }
    try {
      await expect(facilitate(floor)).rejects.toThrow(expire ? /expired/ : /abort/i)
      expect(fenced).toBe(true)
      expect(floor.get().done).toEqual([])
    } finally { close() }
  }
})

test('persistently malformed ballots block without fabricating approval or consuming unlimited retries', async () => {
  let requests = 0
  const {floor,close} = live((allowed,_id,room) => {
    if (!room.motions.length) return motion('Use light')
    if (allowed.includes('vote')) { requests++; return {...yes,yes:'true'} }
    return answer
  })
  try {
    await expect(facilitate(floor)).rejects.toThrow(/valid response/)
    expect(requests).toBe(6)
    expect(floor.get().motions[0].votes).toEqual([])
    expect(floor.get().done).toEqual([])
  } finally { close() }
})

test('a malformed ballot is repaired independently without a fallback vote or leaking the draft', async () => {
  let attempts = 0
  const {floor,close} = live((allowed,id,room,prompt) => {
    expect(prompt).not.toContain('discarded draft')
    if (!room.motions.length) return motion('Use light')
    if (allowed.includes('vote')) {
      if (id === 'a' && !attempts++) return {...yes,yes:'false',reason:'discarded draft'}
      return {...yes,yes:id !== 'a'}
    }
    return allowed.includes('done') ? done : answer
  })
  try {
    await facilitate(floor)
    expect(attempts).toBe(2)
    expect(floor.get().motions[0].votes.find(v => v.by === 'a')?.yes).toBe(false)
    expect(JSON.stringify(floor.get())).not.toContain('discarded draft')
  } finally { close() }
})
