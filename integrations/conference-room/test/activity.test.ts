import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import host from '../host.ts'
import manifest from '../integration.ts'
import { Journal } from '../journal.ts'
import { Coordinator } from '../coordinator.ts'
import type { RestrictedAgents, RestrictedMember } from '#host/integration-contract.ts'
import type { Room, Entry, Member } from '../contract.ts'
import { AgentActivity } from '../agent-activity.ts'
import { discussion } from '../discussion.ts'

function fixture() {
  const members: (Member & RestrictedMember)[] = ['artist','director','engineer'].map(id => ({
    id, name: id, project: '', role: id, agenda: 'Review', model: 'example', effort: 'medium', engine: 'pi',
    status: 'joined', opening: 'opening by ' + id, notes: 'secret ' + id, percent: 0,
  }))
  const room: Room = { id: 'one', title: 'First day', goal: 'A long question', project: '', members, createdAt: 1, web: false,
    status: 'inviting', minutes: 10, entries: [], revision: 0, motions: [], notebook: [], done: [] }
  const push = (kind: string, by: string, text = kind, extra: Partial<Entry> = {}) => {
    const n = ++room.revision
    room.entries.push({id:'e'+n,at:n,by,kind,text,...extra})
  }
  push('create','user',room.goal)
  push('ack','artist')
  push('log','system','artist researched: Story.md.')
  push('prepare','artist')
  push('ready','artist')
  push('join','artist')
  return {room, members, push}
}

test('the room shows released openings, replies and guidance, never preparation or audit entries', () => {
  const {room, push} = fixture()
  expect(discussion(room)).toEqual([])
  push('join','director'); push('join','engineer')
  room.deadline = 60000
  push('propose','director'); push('log','system','internal'); push('say','artist'); push('guide','user')
  push('vote','artist','secret ballot'); push('done','artist')
  expect(discussion(room).map(e => e.text)).toEqual(['opening by artist','opening by director','opening by engineer','propose','say','guide','done'])
  expect(room.entries.length).toBe(14)
})

test('an open agent sees its own progress and sent replies only; replay is idempotent', () => {
  const {room,push} = fixture()
  const feed = new AgentActivity()
  expect(feed.accept(room)).toBe(true)
  const initial = feed.state()
  expect(feed.accept(room)).toBe(false)
  expect(feed.state()).toBe(initial)
  expect(feed.read('artist').items.map(i => i.text).join(' ')).toContain('Story.md')
  expect(JSON.stringify(feed.read('artist'))).not.toContain('opening by')
  expect(feed.read('uninvited').items).toEqual([])
  push('join','director'); push('join','engineer'); room.deadline = 60000; room.status = 'live'
  feed.accept(room)
  const other = feed.state().agentActivity.director
  push('log','system','Preparing a reply',{ agent:'artist', working:true })
  feed.accept(room)
  expect(feed.read('artist').items.at(-1)?.kind).toBe('working')
  expect(feed.state().agentActivity.director).toBe(other)
  expect(JSON.stringify(feed.state())).not.toContain('Preparing a reply')
  push('defer','user')
  feed.accept(room)
  expect(feed.read('artist').items.at(-1)?.kind).not.toBe('working')
  push('say','artist','My answer')
  push('say','director','Another answer')
  push('vote','artist','secret ballot')
  push('cancel','user'); room.status = 'cancelled'
  feed.accept(room)
  const mine = feed.read('artist')
  expect(mine.items.filter(i => i.kind==='reply').map(i=>i.text)).toEqual(['opening by artist','My answer'])
  expect(mine.items.some(i=>i.kind==='working')).toBe(false)
  expect(JSON.stringify(mine)).not.toMatch(/secret|Another answer|opening by director/)
  const replay = new AgentActivity()
  replay.accept(room)
  expect(replay.read('artist')).toEqual(mine)
})

test('a clarification leaves preparation active, but a declined seat stops the whole group', () => {
  const {room,push} = fixture()
  room.entries = room.entries.slice(0,1)
  room.revision = 1
  const feed = new AgentActivity()
  push('log','system','Reading the brief',{agent:'artist',working:true})
  push('guide','user','Check the door')
  feed.accept(room)
  expect(feed.read('artist').items.at(-1)?.kind).toBe('working')
  push('decline','director','Cannot attend')
  room.status = 'stalled'
  feed.accept(room)
  expect(feed.read('artist').items.at(-1)?.kind).toBe('step')
  expect(feed.read('director').items.at(-1)?.text).toBe('Cannot attend')
  expect(JSON.stringify(feed.read('artist'))).not.toContain('Cannot attend')
})

test('the first native window can read archived activity before anyone opens the integration', async () => {
  const root = mkdtempSync(join(tmpdir(),'agent-timeline-'))
  let open = false
  let bindings = 0
  const part = await host({
    id:manifest.id,live:true,options:{},changed() {},connected:()=>true,log() {},
    hobkin:()=>{ throw Error('No direct chat access') }, dataRoot:()=>{ if (!open) throw Error('Not ready'); return root },
    snapshotWork:()=>undefined,startWorkflow:async()=>{throw Error('No workflows')},
    restrictedAgents:()=>{ bindings++; return {list:()=>[], subscribe:()=>()=>{}, reserve:async()=>{throw Error('No invitation')} } },
  })
  try {
    expect(part.state?.()).toBeUndefined()
    const folder = join(root, 'integrations',manifest.id)
    mkdirSync(folder,{recursive:true})
    const db = new Journal(join(folder,'rooms.sqlite'))
    const {room} = fixture()
    const invites = room.members.map(({id,role,agenda})=>({id,role,agenda}))
    const archived = db.create({title:room.title,goal:room.goal,web:false,project:'',minutes:10,invites},room.members)
    db.owner(archived.id,{type:'cancel',confirm:true})
    db.close()
    open = true
    const snapshot = part.state?.()
    expect(part.state?.()).toBe(snapshot)
    expect(bindings).toBe(1)
    expect(JSON.stringify(snapshot)).not.toMatch(/Invited|First day|cancelled/)
    const read = part.handlers?.['conference-room.agent-activity']
    expect(read?.({id:'director'} as never)).toMatchObject({id:'director',items:[{title:room.title},{text:'Conference cancelled'}]})
    expect(read?.({id:'someone-else'} as never)).toEqual({id:'someone-else',items:[]})
  } finally { await part.close?.(); rmSync(root,{recursive:true,force:true}) }
})

test('committed updates wake open agent windows while a provider is working; history reopens without a new turn', async () => {
  const store = new Journal(':memory:')
  const {room, members} = fixture()
  const invites = room.members.map(({id,role,agenda}) => ({id,role,agenda}))
  const input = {title:room.title,goal:room.goal,web:false,project:'',minutes:10,invites}
  const old = store.create(input, room.members)
  store.owner(old.id,{type:'cancel',confirm:true})
  const waiting = Promise.withResolvers<void>()
  let asks = 0
  let published = 0
  const access: RestrictedAgents = {list:()=>members,subscribe:()=>()=>{},reserve:async()=>({
    members, release:async()=>{}, compact:async()=>{},
    ask:async (_id,_system,_prompt,signal) => {
      asks++
      waiting.resolve()
      await new Promise<void>(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}))
      throw Error('stopped')
    },
  })}
  const coordinator = new Coordinator(store, access, () => { published++ })
  try {
    expect(coordinator.activity.read('artist').items.at(-1)?.text).toBe('Conference cancelled')
    expect(asks).toBe(0)
    const id = await coordinator.create(input)
    await waiting.promise
    expect(asks).toBe(3)
    expect(published).toBeGreaterThan(0)
    const before = coordinator.activity.state().agentActivity.artist
    const viewed = await coordinator.watch({ room: old.id })
    const changes = coordinator.watch({ room: old.id, version: viewed.version })
    const liveRows = coordinator.activity.read('artist').items.slice(2)
    coordinator.remove({ room: old.id, revision: viewed.room!.revision, confirm: true })
    const refreshed = await changes
    expect(refreshed.room).toBeUndefined()
    expect(refreshed.rooms.map(r => r.id)).toEqual([id])
    expect(coordinator.activity.read('artist').items).toEqual(liveRows)
    const stamp = coordinator.activity.state()
    expect(stamp.agentActivity.artist).not.toBe(before)
    expect(coordinator.activity.read('artist').items.at(-1)?.kind).toBe('working')
    await coordinator.control(id,{type:'cancel',confirm:true})
    expect(coordinator.activity.state()).not.toBe(stamp)
    expect(coordinator.activity.read('artist').items.at(-1)?.text).toBe('Conference cancelled')
    expect(asks).toBe(3)
  } finally { await coordinator.close() }
})
