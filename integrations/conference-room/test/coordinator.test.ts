import { expect, test } from 'bun:test'
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { RestrictedAgents, RestrictedGroup, RestrictedMember } from '#host/integration-contract.ts'
import type { CreateRoom, Room, Seat, SystemAction, OwnerAction } from '../contract.ts'
import { Coordinator } from '../coordinator.ts'
import { projectFixture } from './project-fixture.ts'

const project = projectFixture()
const agents: RestrictedMember[] = ['aa','bb','cc'].map(id => ({id, name:id, project, model:'provider/model', effort:'medium', percent:0, engine:'pi'}))
const input: CreateRoom = {project, title:'Dialog', goal:'Assess a prototype.', minutes:180, web:false, invites:agents.map(a => ({id:a.id,role:a.id,agenda:'Review'}))}
function setup(members: RestrictedMember[] = agents) {
  let room: Room
  const released: string[] = []
  let submitted = 0
  const waiting = Promise.withResolvers<void>()
  const group: RestrictedGroup = { members, compact:async () => {}, release:async outcome => { released.push(outcome) },
    ask:async (_, _s, _p, signal) => { waiting.resolve(); await new Promise<void>(resolve => signal.addEventListener('abort', () => resolve(), {once:true})); return {text:'{"type":"ack","files":[],"focus":"a"}',model:'provider/model',effort:'medium'} } }
  const access: RestrictedAgents = {list:() => members, subscribe:() => () => {},reserve:async () => group}
  const store = {
    create: ({ debate: _debate, ...args }: CreateRoom, seats: Seat[]): Room => room = { ...args, members:seats.map(m => ({...m,status:'invited'})), status:'inviting', id:'abc', createdAt:0, revision:0, entries:[], motions:[], notebook:[], done:[] },
    list:() => room ? [room] : [], get:() => room, view:() => room,
    remove:() => { throw Error('Unexpected deletion') },
    owner: (_:string, action:OwnerAction) => { if (action.type === 'cancel') room = {...room,status:'cancelled'}; return room },
    system: (_:string, action:SystemAction) => { if(action.type === 'expire') room = {...room,status:'expired'}; return room },
    agent: () => { submitted++; return room }, close:() => {},
  }
  const coordinator = new Coordinator(store,access)
  return { coordinator, waiting, released, submitted:() => submitted }
}

test('three Home chats can discuss any topic or use one explicitly selected checkout', async () => {
  for (const checkout of [false, true]) {
    const folder = checkout ? realpathSync(mkdtempSync(join(tmpdir(), 'conference-project-'))) : ''
    const {coordinator, waiting, released} = setup(agents.map(agent => ({ ...agent, project: '' })))
    try {
      if (folder) mkdirSync(join(folder, '.git'))
      const room = await coordinator.create({ ...input, project: folder })
      await waiting.promise
      const screen = await coordinator.watch({room})
      expect(screen.room?.members).toHaveLength(3)
      expect(screen.room?.project).toBe(folder)
      expect(screen.agents.every(agent => !agent.project)).toBe(true)
    } finally {
      await coordinator.close()
      if (folder) rmSync(folder, {recursive:true})
    }
    expect(released).toHaveLength(1)
  }
})

test('an arbitrary non-project folder releases the whole reservation before any turn', async () => {
  const {coordinator, released} = setup(agents.map(agent => ({ ...agent, project: '' })))
  try {
    await expect(coordinator.create(input)).rejects.toThrow('checkout')
    expect((await coordinator.watch({})).rooms).toEqual([])
    expect(released).toHaveLength(1)
  } finally { await coordinator.close() }
})

test('stop aborts all answer branches immediately and leaves a readable archive and cancellation notice', async () => {
  const {coordinator, waiting, released, submitted} = setup()
  const id = await coordinator.create(input)
  await waiting.promise
  const before = await coordinator.watch({room:id})
  const notification = coordinator.watch({room:id,version:before.version})
  await coordinator.control(id,{type:'cancel',confirm:true})
  expect((await notification).room?.status).toBe('cancelled')
  expect((await coordinator.watch({room:id})).room?.status).toBe('cancelled')
  expect(released).toHaveLength(1)
  expect(released[0]).toMatch(/cancelled/i)
  expect(submitted()).toBe(0)
  await coordinator.close()
  expect(released).toHaveLength(1)
})

test('existing agents with completed turns automatically enter noResearch mode without source.json', async () => {
  const preparedAgents = agents.map(agent => ({ ...agent, turns: 2 }))
  const { coordinator, waiting } = setup(preparedAgents)
  try {
    const id = await coordinator.create({ ...input, reportOnly: true })
    await waiting.promise
    const screen = await coordinator.watch({ room: id })
    expect(screen.room?.noResearch).toBe(true)
  } finally {
    await coordinator.close()
  }
})
