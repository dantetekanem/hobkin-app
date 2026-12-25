import { expect, test } from 'bun:test'
import { Check } from 'typebox/value'
import type { Candidate, CreateRoom } from '../contract.ts'
import { invitation } from '../host.ts'

const project = '/game'
const ids = ['a1111111', 'b2222222', 'c3333333']
const seats: Candidate[] = ids.map(id => ({ id, name: id, project, engine: 'pi', model: 'example/model', effort: 'medium', percent: 0 }))
const input = { title: 'Opening', goal: 'Choose one cue', invites: ids.map((id, i) => ({ id: `durable:${id}`, role: `Role ${i}`, agenda: `Check ${i}` })) }
const run = { agent: 'hobkin:deaf0123:4', id: 'request' }

function fixture(available = seats) {
  const received: CreateRoom[] = []
  const tool = invitation(() => available, async request => { received.push(request); return 'new-id' })
  return { tool, received }
}

test('a sidebar or main chat invitation names existing durables and uses the same room creation path', async () => {
  const { tool, received } = fixture()
  expect(tool.name).toBe('invite')
  expect(tool.agents).toEqual(['main', 'durable'])
  expect(Check(tool.parameters, input)).toBe(true)
  const answer = await tool.execute({ ...input, project }, run)
  expect(answer).toBe(JSON.stringify({ room: 'new-id', invited: 3 }))
  expect(received).toEqual([{...input, project, minutes: 180, web: false, invites: input.invites.map((invite, i) => ({...invite, id: ids[i]}))}])
  await tool.execute({...input, minutes: 6}, { ...run, agent: '#main' })
  expect(received[1].minutes).toBe(6)
  expect(received[1].project).toBe('')
})

test('a chat can name deliverables and ask for a report only, but not bring back isolation or a data grant', async () => {
  const {tool, received}=fixture()
  const constraints={reportOnly:true,outputs:['Options','Development plan']}
  expect(Check(tool.parameters,{...input,...constraints})).toBe(true)
  for (const old of [{isolated:true},{requireSources:true},{noResearch:true},{tools:false}]) expect(Check(tool.parameters,{...input,...constraints,...old})).toBe(false)
  await tool.execute({...input,...constraints},run)
  expect(received[0]).toMatchObject(constraints)
})

test('a room may include Home and unrelated projects, with or without an explicit research folder', async () => {
  const { tool, received } = fixture([seats[0], { ...seats[1], project: '' }, { ...seats[2], project: '/other' }])
  const request = { ...input, project: '/another game' }
  expect(Check(tool.parameters, request)).toBe(true)
  await tool.execute(request, run)
  await tool.execute(input, run)
  expect(received.map(r => r.project)).toEqual(['/another game', ''])
  expect(received[0].invites.map(i => i.id)).toEqual(ids)
})

test('no substitute or launch for missing, busy or duplicate agents', async () => {
  for (const available of [[], seats.slice(0, 2)]) {
    const { tool, received } = fixture(available)
    await expect(tool.execute(input, run)).rejects.toThrow()
    expect(received).toHaveLength(0)
  }
  const { tool, received } = fixture()
  await expect(tool.execute({...input, invites:[...input.invites.slice(0,2),{...input.invites[2],id:ids[0]}]},run)).rejects.toThrow()
  await expect(tool.execute(input,{...run,agent:'job:background'})).rejects.toThrow()
  await expect(tool.execute(input,{...run,signal:AbortSignal.abort()})).rejects.toThrow()
  expect(received).toHaveLength(0)
})

test('the agent invitation schema cannot carry owner controls, launch settings or research permissions', () => {
  const { tool } = fixture()
  for (const extra of [{ action: { type: 'extend', minutes: 10 } }, { project: 123 }, { web: true }, { minutes: 0 },
    { invites: input.invites.slice(1) }, { invites: input.invites.map(i => ({ ...i, model: 'other' })) }]) {
    expect(Check(tool.parameters, { ...input, ...extra })).toBe(false)
  }
})
