import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { createServer } from 'node:http'
import { spawn } from 'node:child_process'
import { mkdirSync, writeFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import type { AddressInfo } from 'node:net'
import { readGoals } from 'hobkin/src/cli/work/goals.mjs'
import { chooseProject, fileItem, readItems, updateItem } from 'hobkin/src/cli/work/store.mjs'
import { workProjectGoalsHttp, type GoalSeat } from '../src/work-project-goals-http.ts'
import { temporaryDirectory } from './support.ts'

const entry = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
const token = 'fixture-only-auth-token-for-goals'
const hobkin = 'a1b2c3d4'
const other = 'bbccddaa'

async function fixture(t: TestContext) {
  const root = realpathSync(temporaryDirectory(t))
  const folder = join(root,'api')
  mkdirSync(folder);mkdirSync(join(root,'client'))
  chooseProject(root,folder,'important')
  let launches = 0, confirmations=0
  let approved=true, onConfirm=()=>{}
  const seat: GoalSeat = {
    home:root, dataRoot:root, epoch:'fixture-epoch',app:{},planners:[],
    start: async ({cwd,text}) => {
      assert.equal(cwd,folder);assert.match(text,/Plan the same feature/)
      const id=launches++ ? other : hobkin
      seat.planners=[...seat.planners,{id,state:'waiting',waiting:{since:'2026-01-01T00:00:00.000Z',seen:false}}]
      return {id,run:launches===1?'fixture-first-turn':null}
    },refresh:async()=>{}
  }
  const handle=workProjectGoalsHttp(token,()=>seat,async()=>{confirmations++;onConfirm();return approved})
  const server=createServer((req,res)=>{if(!handle(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise<void>(resolve=>server.close(()=>resolve())))
  const port=(server.address() as AddressInfo).port
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port,token}))
  const post=async(payload:object)=>fetch(`http://127.0.0.1:${port}/work/goal`,{method:'POST',headers:{authorization:`Bearer ${token}`,'x-hobkin-home':encodeURIComponent(root),'content-type':'application/json'},body:JSON.stringify(payload)})
  const run=(...args:string[])=>new Promise<{status:number|null;stdout:string;stderr:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[entry,'work','goal',...args,'--home',root],{cwd:root,env:{...process.env,HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:''},stdio:['ignore','pipe','pipe']})
    let stdout='',stderr='';child.stdout.on('data',chunk=>{stdout+=chunk});child.stderr.on('data',chunk=>{stderr+=chunk});child.on('error',reject);child.on('close',status=>resolve({status,stdout,stderr}))
  })
  return {root,seat,post,run,counts:()=>({launches,confirmations}),deny:()=>{approved=false},during:(fn:()=>void)=>{onConfirm=fn}}
}
function success(result:{status:number|null;stdout:string;stderr:string}) {assert.equal(result.status,0,result.stdout+result.stderr);return JSON.parse(result.stdout)}

test('actual goal CLI distinguishes preview, linked planner/turn, same-title exact goals and waiting-only removal',async t=>{
  const f=await fixture(t)
  const words='Plan the same feature'
  const preview=success(await f.run('add','api',words,'--preview'))
  assert.equal(preview.status,'preview');assert.equal(readGoals(f.root,'api').length,0);assert.deepEqual(f.counts(),{launches:0,confirmations:0})
  const first=success(await f.run('add','api',words))
  assert.equal(first.status,'saved');assert.equal(first.planner,'turn-admitted');assert.equal(first.hobkin,hobkin);assert.equal(first.run,'fixture-first-turn')
  const second=success(await f.run('add','api',words))
  assert.equal(second.planner,'conversation-admitted-no-run');assert.notEqual(first.goal,second.goal);assert.equal(second.hobkin,other)
  const add=(key:string,goal?:string)=>fileItem(f.root,'api',{key,kind:'feature',title:key,brief:'Fixture proof',...(goal?{goal}:{})})
  const waiting=add('waiting',first.goal), running=add('running',first.goal), complete=add('complete',first.goal), unrelated=add('unrelated'), another=add('other goal',second.goal)
  updateItem(f.root,'api',running.id,{state:'doing'});updateItem(f.root,'api',complete.id,{state:'merged'})
  assert.equal(success(await f.run('list','api')).rows.length,2)
  const shown=success(await f.run('show','api',first.goal)).rows[0];assert.equal(shown.phase,'building');assert.deepEqual(shown.tasks,{total:3,finished:1,working:1});assert.equal(shown.planner.state,'waiting')
  assert.notEqual((await f.run('show','api',words)).status,0)
  assert.equal(success(await f.run('pause','api',first.goal)).state,'paused')
  assert.equal(success(await f.run('show','api',first.goal)).rows[0].phase,'paused')
  assert.equal(success(await f.run('resume','api',first.goal)).state,'active')
  assert.deepEqual(success(await f.run('remove','api',first.goal)).dropped,['waiting'])
  assert.deepEqual(Object.fromEntries(readItems(f.root,'api').map(item=>[item.id,item.state])),{[waiting.id]:'dropped',[running.id]:'doing',[complete.id]:'merged',[unrelated.id]:'open',[another.id]:'open'})
  assert.equal(success(await f.run('list','api')).rows[0].id,second.goal)
  assert.deepEqual(f.counts(),{launches:2,confirmations:3})
})

test('a revision ticket cannot create a second planner and stale owner/confirmation cannot alter goals',async t=>{
  const f=await fixture(t)
  const request={v:1,action:'add',project:'api',words:'Plan the same feature',preview:true}
  const preview=async()=>await (await f.post(request)).json() as {generation:string}
  const a=await preview(),b=await preview()
  const apply=(p:{generation:string})=>f.post({...request,preview:false,generation:p.generation})
  assert.equal((await apply(a)).status,200)
  assert.equal((await apply(a)).status,409)
  assert.equal((await apply(b)).status,409)
  const c=await preview();f.during(()=>{f.seat.epoch='changed-owner'})
  assert.equal((await apply(c)).status,409)
  assert.equal(readGoals(f.root,'api').length,1);assert.equal(f.counts().launches,1)
  const d=await preview();f.deny();assert.equal((await apply(d)).status,409);assert.equal(f.counts().launches,1)
})
