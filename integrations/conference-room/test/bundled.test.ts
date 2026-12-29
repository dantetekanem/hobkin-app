import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { IntegrationHost } from '#host/integration-host.ts'
import type { ConferenceAgents, ConferenceMember } from '#host/integration-contract.ts'
import manifest from '../integration.ts'
import host from '../host.ts'
import type { Screen } from '../contract.ts'
import { afterReportBrief } from '../moderator.ts'
import { RoomView } from '../window/RoomView.tsx'

const candidates: ConferenceMember[] = ['a1111111','b2222222','c3333333'].map(id => ({
  id, name:id, engine:'pi', model:'example', effort:'medium', project:'', percent:0, state:'waiting', turns:0,
}))
const call = {agent:'#main', id:'invitation'}
const args = {title:'Opening', goal:'Discuss the opening', invites:candidates.map(({id})=>({id:'durable:'+id,role:id,agenda:'Review'}))}

test('the bundled switch gates invitations and native activity, protects a live meeting and keeps its history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bundled-room-'))
  const db = join(root,'integrations',manifest.id,'rooms.sqlite')
  let turns = 0, stopped = 0, phoneChanges = 0
  const access: ConferenceAgents = {
    list: () => candidates,
    subscribe: () => () => {},
    send: (_, { signal }) => {
      turns++
      return new Promise((_, reject) => signal.addEventListener('abort', () => { stopped++; reject(signal.reason) }, {once:true}))
    },
    facilitate: async () => { throw Error('Nobody has joined') },
    delegateReport: async () => { throw Error('There is no report') },
  }
  const load = () => IntegrationHost.load({
    live:true, integrations:[{folder:manifest.id, manifest, host}],
    hobkin: () => ({hobkins:{conference:{bind:(id: string, signal: AbortSignal) => {
      expect(id).toBe('conference-room')
      expect(signal.aborted).toBe(false)
      return access
    }}}}) as never,
    phoneChanged: () => { phoneChanges++ },
    dataRoot:()=>root, snapshotWork:()=>undefined, connected:()=>true, changed() {},
  })
  let app = await load()
  const watch = () => app.handlers()['conference-room.watch']({} as never) as Promise<Screen>
  const tool = 'conference_room_invite'
  try {
    expect(app.catalog()).toMatchObject([{id:manifest.id,experimental:true,running:false}])
    const runtime = app.runtimeOption()!
    expect(runtime.tools()).toEqual([])
    expect((await runtime.callTool(tool, args, call)).failed).toBe(true)
    expect(app.slice(manifest.id)).toBeUndefined()
    expect(app.phoneConferences).toBeUndefined()
    expect(existsSync(db)).toBe(false)
    await app.setRunning(manifest.id, true)
    expect(app.catalog()[0]?.agentActivity).toBe(true)
    expect(runtime.tools().map(t=>[t.name,t.agents])).toEqual([[tool,['main','durable']],
      ['conference_room_list_swarm',['main','durable']], ['conference_room_propose_swarm',['main','durable']],
      ...['join','say','propose','vote','note','read'].map(name => ['conference_room_' + name, ['durable']])])
    const {room} = JSON.parse((await runtime.callTool(tool,args,call)).text)
    expect(room).toBeString()
    expect(app.phoneConferences?.().items).toMatchObject([{ id: room, status: 'inviting' }])
    await new Promise<void>(resolve => setImmediate(resolve))
    expect(turns).toBe(3)
    const before = phoneChanges
    await runtime.callTool('conference_room_join', { room, opening: 'Try a small release' }, { agent: `hobkin:${candidates[0].id}:1`, id: 'join' })
    expect(phoneChanges).toBeGreaterThan(before)
    expect(app.phoneConferences?.(room).items).toMatchObject([{ kind: 'opening', text: 'Try a small release' }])
    expect(JSON.stringify(app.slice(manifest.id))).not.toContain('Try a small release')
    await expect(app.setRunning(manifest.id,false)).rejects.toThrow(/stop|finish/i)
    expect(stopped).toBe(0)
    const erase = 'conference-room.delete'
    expect(manifest.commands[erase].privateWindow).toBe(true)
    expect((await runtime.callTool(erase, { room, confirm:true, revision:1 }, call)).failed).toBe(true)
    expect(() => app.handlers()[erase]({ room, confirm:true, revision:1 } as never)).toThrow(/finish|stop|release/i)
    expect((await watch()).rooms).toHaveLength(1)
    await app.handlers()['conference-room.control']({room,action:{type:'cancel',confirm:true}} as never)
    expect(stopped).toBe(3)
    const stale = app.handlers()['conference-room.watch']
    const oldFeed = app.phoneConferences!
    await app.setRunning(manifest.id,false)
    expect(runtime.tools()).toEqual([])
    expect((await runtime.callTool(tool,args,call)).failed).toBe(true)
    expect(app.slice(manifest.id)).toBeUndefined()
    expect(app.phoneConferences).toBeUndefined()
    expect(oldFeed(room).gone).toBe(true)
    expect(existsSync(db)).toBe(true)
    app.close()
    app = await load()
    expect(app.ids()).toEqual([])
    await app.setRunning(manifest.id,true)
    expect(() => stale({} as never)).toThrow()
    expect((await watch()).rooms).toMatchObject([{id:room,status:'cancelled'}])
    expect(app.phoneConferences?.().items).toMatchObject([{ id: room, status: 'cancelled' }])
    expect(app.phoneConferences?.(room).items).toMatchObject([{ kind: 'opening', text: 'Try a small release' }, { kind: 'report' }])
    expect(app.handlers()['conference-room.agent-activity']({id:candidates[0].id} as never)).toMatchObject({id:candidates[0].id})
    const [{ revision }] = (await watch()).rooms
    expect(() => app.handlers()[erase]({ room, revision } as never)).toThrow(/confirm/i)
    await app.handlers()[erase]({ room, revision, confirm:true } as never)
    expect((await watch()).rooms).toEqual([])
    expect(app.phoneConferences?.().items).toEqual([])
    expect(app.phoneConferences?.(room).gone).toBe(true)
    expect(app.handlers()['conference-room.agent-activity']({id:candidates[0].id} as never)).toEqual({id:candidates[0].id,items:[]})
    expect([turns, stopped]).toEqual([3, 3])
    await app.setRunning(manifest.id,false)
  } finally {
    app.close()
    rmSync(root,{recursive:true,force:true})
  }
})

test('conference_room_propose accepts 6,001 and 10,000 chars end to end, rejects 10,001, and preserves unrelated limits', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bundled-proposal-bounds-'))
  const text6001 = 'word '.repeat(1200) + 'Z'
  const text10000 = 'plan '.repeat(1999) + 'end00'
  const text10001 = 'plan '.repeat(2000) + 'X'
  expect([text6001.length, text10000.length, text10001.length]).toEqual([6001, 10000, 10001])

  const delivery = { kind: 'finding', answer: 'No verified run', limit: 'Missing trace', check: 'Replay the route' }
  const settledT1 = Promise.withResolvers<void>()
  const challengePrompts: string[] = []
  let turnSeq = 0
  const turnCall = (agentId: string) => ({ agent: `hobkin:${agentId}:${++turnSeq}`, id: `call-${turnSeq}` })
  let runtime!: NonNullable<ReturnType<IntegrationHost['runtimeOption']>>
  let turnFailure: unknown

  const access: ConferenceAgents = {
    list: () => candidates,
    subscribe: () => () => {},
    facilitate: async ({ prompt }) => ({
      model: 'example',
      effort: 'high',
      text: !prompt.startsWith('Build the agenda') ? '{"action":"call_vote"}' : JSON.stringify({
        topics: [
          { title: 'Topic 1', owner: candidates[0]!.id, summary: 'Settle T1', covers: ['G1', 'C1'] },
          { title: 'Topic 2', owner: candidates[1]!.id, summary: 'Settle T2', covers: ['G2', 'C2'] },
          { title: 'Topic 3', owner: candidates[2]!.id, summary: 'Settle T3', covers: ['C3'] },
        ],
      }),
    }),
    delegateReport: async () => {},
    send: async (id, { room, label, prompt, signal }) => {
      try {
        if (label === 'Join and open') {
          if (id === candidates[0]!.id) {
            const overOpening = await runtime.callTool('conference_room_join', { room, opening: 'o'.repeat(6001) }, turnCall(id))
            expect(overOpening.failed).toBe(true)
            const maxOpening = await runtime.callTool('conference_room_join', { room, opening: 'o'.repeat(6000), concerns: ['Q1'] }, turnCall(id))
            expect(maxOpening.failed).toBeUndefined()
          } else {
            const joined = await runtime.callTool('conference_room_join', { room, opening: `Opening ${id}`, concerns: [`Concern ${id}`] }, turnCall(id))
            expect(joined.failed).toBeUndefined()
          }
          return { status: 'completed', text: 'Joined.' }
        }

        if (label === 'Propose: Topic 1') {
          const over10k = await runtime.callTool('conference_room_propose', {
            room, topic: 'T1', delivery, text: text10001, rationale: 'Valid rationale',
          }, turnCall(id))
          expect(over10k.failed).toBe(true)

          const overRationale = await runtime.callTool('conference_room_propose', {
            room, topic: 'T1', delivery, text: 'Short proposal', rationale: 'r'.repeat(4001),
          }, turnCall(id))
          expect(overRationale.failed).toBe(true)

          const accepted6001 = await runtime.callTool('conference_room_propose', {
            room, topic: 'T1', delivery, text: text6001, rationale: 'r'.repeat(4000),
          }, turnCall(id))
          expect(accepted6001).toEqual({ text: 'Your proposal is P1. It is in the room.' })

          const read6001 = JSON.parse((await runtime.callTool('conference_room_read', { room }, turnCall(candidates[1]!.id))).text)
          expect(read6001.proposal.text).toContain(text6001)

          const overRevise = await runtime.callTool('conference_room_propose', {
            room, topic: 'T1', delivery, text: text10001, rationale: 'Oversized revision', revises: 'P1',
          }, turnCall(id))
          expect(overRevise.failed).toBe(true)

          const accepted10000 = await runtime.callTool('conference_room_propose', {
            room, topic: 'T1', delivery, text: text10000, rationale: 'Expanded to full 10,000-character decision', revises: 'P1',
          }, turnCall(id))
          expect(accepted10000).toEqual({ text: 'Your proposal is P2. It is in the room.' })

          const read10000 = JSON.parse((await runtime.callTool('conference_room_read', { room }, turnCall(candidates[1]!.id))).text)
          expect(read10000.proposal.text).toContain(text10000)
          return { status: 'completed', text: 'Proposed.' }
        }

        if (label === 'Challenge: Topic 1') {
          challengePrompts.push(prompt)
          if (id === candidates[1]!.id) {
            const overSay = await runtime.callTool('conference_room_say', {
              room, topic: 'T1', motion: 'P2', text: 's'.repeat(6001), objection: false,
            }, turnCall(id))
            expect(overSay.failed).toBe(true)
            const maxSay = await runtime.callTool('conference_room_say', {
              room, topic: 'T1', motion: 'P2', text: 's'.repeat(6000), objection: false,
            }, turnCall(id))
            expect(maxSay.failed).toBeUndefined()
          } else {
            const okSay = await runtime.callTool('conference_room_say', {
              room, topic: 'T1', motion: 'P2', text: 'Endorse P2 wording.', objection: false,
            }, turnCall(id))
            expect(okSay.failed).toBeUndefined()
          }
          return { status: 'completed', text: 'Reviewed.' }
        }

        if (label === 'Vote: Topic 1') {
          const voted = await runtime.callTool('conference_room_vote', {
            room, motion: 'P2', yes: true, reason: `Vote from ${id}`,
          }, turnCall(id))
          expect(voted.failed).toBeUndefined()
          return { status: 'completed', text: 'Voted.' }
        }

        if (label === 'Propose: Topic 2') {
          settledT1.resolve()
          return await new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true }))
        }
        return { status: 'completed', text: 'Done.' }
      } catch (error) {
        turnFailure ??= error
        settledT1.reject(error)
        throw error
      }
    },
  }

  const app = await IntegrationHost.load({
    live: true,
    integrations: [{ folder: manifest.id, manifest, host }],
    hobkin: () => ({ hobkins: { conference: { bind: () => access } } }) as never,
    dataRoot: () => root,
    snapshotWork: () => undefined,
    connected: () => true,
    changed() {},
  })

  try {
    await app.setRunning(manifest.id, true)
    runtime = app.runtimeOption()!
    const proposeSchema = runtime.tools().find(t => t.name === 'conference_room_propose')?.parameters as {
      properties: Record<string, { maxLength?: number }>
    }
    expect(proposeSchema.properties.text?.maxLength).toBe(10000)
    expect(proposeSchema.properties.rationale?.maxLength).toBe(4000)
    const saySchema = runtime.tools().find(t => t.name === 'conference_room_say')?.parameters as {
      properties: Record<string, { maxLength?: number }>
    }
    expect(saySchema.properties.text?.maxLength).toBe(6000)
    const joinSchema = runtime.tools().find(t => t.name === 'conference_room_join')?.parameters as {
      properties: Record<string, { maxLength?: number }>
    }
    expect(joinSchema.properties.opening?.maxLength).toBe(6000)

    const { room } = JSON.parse((await runtime.callTool('conference_room_invite', { ...args, outputs: ['Topic 1', 'Topic 2'] }, call)).text) as { room: string }
    await settledT1.promise
    if (turnFailure) throw turnFailure

    expect(challengePrompts).toHaveLength(2)
    for (const prompt of challengePrompts) expect(prompt).toContain(text10000)

    const screen = await (app.handlers()['conference-room.watch']({ room } as never) as Promise<Screen>)
    const saved = screen.room!
    expect(saved.motions).toHaveLength(2)
    expect(saved.motions[0]).toMatchObject({ id: 'P1', status: 'superseded' })
    expect(saved.motions[0]!.text).toEndWith(text6001)
    expect(saved.motions[0]!.rationale).toHaveLength(4000)
    expect(saved.motions[1]).toMatchObject({ id: 'P2', status: 'approved' })
    expect(saved.motions[1]!.text).toEndWith(text10000)
    expect(saved.topics?.[0]).toMatchObject({ id: 'T1', status: 'decided', outcome: saved.motions[1]!.text })
    expect(saved.entries.filter(e => e.kind === 'propose').map(e => e.text)).toEqual(saved.motions.map(m => m.text))

    const readAfterVote = JSON.parse((await runtime.callTool('conference_room_read', { room }, turnCall(candidates[2]!.id))).text)
    expect(readAfterVote.topics[0].outcome).toBe(saved.motions[1]!.text)

    expect(afterReportBrief(saved)).toContain(text10000)
    const phoneTexts = (app.phoneConferences?.(room).items ?? []).map(item => String((item as { text?: unknown }).text ?? ''))
    expect(phoneTexts.some(t => t.includes(text10000))).toBe(true)

    const html = renderToStaticMarkup(createElement(RoomView, { room: saved, connected: true, back: () => {} }))
    expect(html).toContain(text6001)
    expect(html).toContain(text10000)

    await app.handlers()['conference-room.control']({ room, action: { type: 'cancel', confirm: true } } as never)
    await app.setRunning(manifest.id, false)
  } finally {
    app.close()
    rmSync(root, { recursive: true, force: true })
  }
})
