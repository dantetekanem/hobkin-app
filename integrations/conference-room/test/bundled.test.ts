import { expect, test } from 'bun:test'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { IntegrationHost } from '#host/integration-host.ts'
import type { RestrictedAgents } from '#host/integration-contract.ts'
import manifest from '../integration.ts'
import host from '../host.ts'
import type { Candidate, Screen } from '../contract.ts'

const candidates: Candidate[] = ['a1111111','b2222222','c3333333'].map(id => ({
  id, name:id, engine:'pi', model:'example', effort:'medium', project:'', percent:0,
}))
const call = {agent:'#main', id:'invitation'}
const args = {title:'Opening', goal:'Discuss the opening', invites:candidates.map(({id})=>({id:'durable:'+id,role:id,agenda:'Review'}))}

test('the bundled switch gates invitations and native activity, protects a live meeting and keeps its history', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bundled-room-'))
  const db = join(root,'integrations',manifest.id,'rooms.sqlite')
  let reservations = 0, releases = 0
  const access: RestrictedAgents = {
    list: () => candidates,
    subscribe: () => () => {},
    reserve: async () => {
      reservations++
      return {
        members: candidates, compact: async () => {}, release: async () => { releases++ },
        ask: (_, _system, _prompt, signal) => new Promise((_, reject) =>
          signal.addEventListener('abort', () => reject(signal.reason), {once:true})),
      }
    },
  }
  const load = () => IntegrationHost.load({
    live:true, integrations:[{folder:manifest.id, manifest, host}],
    hobkin: () => ({hobkins:{restricted:{bind:(id: string, signal: AbortSignal, optedIn: boolean) => {
      expect(id).toBe('conference-room')
      expect(signal.aborted).toBe(false)
      expect(optedIn).toBe(true)
      return access
    }}}}) as never,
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
    expect(existsSync(db)).toBe(false)
    await app.setRunning(manifest.id, true)
    expect(app.catalog()[0]?.agentActivity).toBe(true)
    expect(runtime.tools().map(t=>[t.name,t.agents])).toEqual([[tool,['main','durable']]])
    const {room} = JSON.parse((await runtime.callTool(tool,args,call)).text)
    expect(room).toBeString()
    expect(reservations).toBe(1)
    await expect(app.setRunning(manifest.id,false)).rejects.toThrow(/stop|finish/i)
    expect(releases).toBe(0)
    const erase = 'conference-room.delete'
    expect(manifest.commands[erase].privateWindow).toBe(true)
    expect((await runtime.callTool(erase, { room, confirm:true, revision:1 }, call)).failed).toBe(true)
    expect(() => app.handlers()[erase]({ room, confirm:true, revision:1 } as never)).toThrow(/finish|stop|release/i)
    expect((await watch()).rooms).toHaveLength(1)
    await app.handlers()['conference-room.control']({room,action:{type:'cancel',confirm:true}} as never)
    expect(releases).toBe(1)
    const stale = app.handlers()['conference-room.watch']
    await app.setRunning(manifest.id,false)
    expect(runtime.tools()).toEqual([])
    expect((await runtime.callTool(tool,args,call)).failed).toBe(true)
    expect(app.slice(manifest.id)).toBeUndefined()
    expect(existsSync(db)).toBe(true)
    app.close()
    app = await load()
    expect(app.ids()).toEqual([])
    await app.setRunning(manifest.id,true)
    expect(() => stale({} as never)).toThrow()
    expect((await watch()).rooms).toMatchObject([{id:room,status:'cancelled'}])
    expect(app.handlers()['conference-room.agent-activity']({id:candidates[0].id} as never)).toMatchObject({id:candidates[0].id})
    const [{ revision }] = (await watch()).rooms
    expect(() => app.handlers()[erase]({ room, revision } as never)).toThrow(/confirm/i)
    await app.handlers()[erase]({ room, revision, confirm:true } as never)
    expect((await watch()).rooms).toEqual([])
    expect(app.handlers()['conference-room.agent-activity']({id:candidates[0].id} as never)).toEqual({id:candidates[0].id,items:[]})
    expect(reservations).toBe(1)
    expect(releases).toBe(1)
    await app.setRunning(manifest.id,false)
  } finally {
    app.close()
    rmSync(root,{recursive:true,force:true})
  }
})
