import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { hostFor, Client, afterTest, temporaryDirectory } from './support.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('named questions and reminders use distinct real host routes; scripted host cannot approve', async t => {
  const directory=temporaryDirectory(t), root=join(directory,'home')
  const host=await hostFor(t,{root,keychain:false,integrationFolder:[],scripted:{reply:()=>({text:'Fixture only'})}})
  const client=await Client.connect(host)
  afterTest(t,()=>client.close())
  await client.live()
  const occurrence=(day:string)=>({id:`fixture:${day}`,routineId:'fixture',on:day,dueAt:`${day}T12:00:00.000Z`,deliveredAt:`${day}T12:00:00.000Z`,timezone:'UTC',title:'Same fixture',next:'Check fixture',status:'pending-confirmation',resolvedAt:null})
  const first=occurrence('2020-01-01'), later=occurrence('2020-01-02')
  const file=join(root,'client','reminder-occurrences.json')
  const resolved={...first,status:'done',resolvedAt:'2020-01-01T13:00:00.000Z'}
  // The first occurrence is a historical fixture, not an approval by the CLI or a synthetic user event.
  writeFileSync(file,JSON.stringify({version:1,entries:[resolved,later]}))
  const before=readFileSync(file,'utf8')
  const run=(...args:string[])=>new Promise<{code:number;out:string;err:string}>(resolve=>{
    execFile(process.execPath,[cli,...args,'--home',root],{cwd:directory,timeout:10_000,env:{HOME:directory,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err}))
  })
  const listed=await run('reminders','list','--json')
  assert.equal(listed.code,0,listed.err)
  assert.deepEqual(JSON.parse(listed.out).rows.map((row:{id:string;status:string})=>[row.id,row.status]),[[first.id,'done'],[later.id,'pending-confirmation']])
  const replay=await run('reminders','dismiss',first.id,'--json')
  assert.equal(replay.code,0,replay.err)
  assert.equal(JSON.parse(replay.out).result,'already-resolved')
  assert.equal(JSON.parse(replay.out).occurrence.status,'done')
  for (const op of ['done','dismiss','open']) {
    const pending=await run('reminders',op,later.id)
    assert.notEqual(pending.code,0)
    assert.match(pending.err,/unavailable/)
  }
  const actions=await run('actions','list','--json')
  assert.equal(actions.code,0,actions.err)
  assert.ok(JSON.parse(actions.out).rows.every((row:{id:string})=>row.id!==first.id&&row.id!==later.id))
  assert.notEqual((await run('actions','show',later.id)).code,0)
  const absent=await run('questions','current','--json')
  assert.notEqual(absent.code,0)
  assert.match(absent.err,/no-window/)
  for (const command of [['questions','defer',later.id,'--revision','fixture'],['questions','receipt',first.id,'--revision','fixture'],['reminders','done',later.id,'--approved']]) {
    assert.notEqual((await run(...command)).code,0)
  }
  assert.equal(readFileSync(file,'utf8'),before)
})
