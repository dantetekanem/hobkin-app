import assert from 'node:assert/strict'
import test from 'node:test'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { ReminderOperator, reminderReportAvailable, type ReminderSeat } from '../src/reminder-operator.ts'
import { reminderState, resolveReminder } from '../src/reminders.ts'
import { matchesReminderReceipt, parseReminderCommand } from 'hobkin/src/cli/reminder-window-contract.mjs'

const occurrence = (day: string) => ({id:`call-office:2020-11-${day}`,routineId:'call-office',on:`2020-11-${day}`,dueAt:`2020-11-${day}T14:00:00.000Z`,deliveredAt:`2020-11-${day}T14:11:00.000Z`,timezone:'America/Toronto',title:'Call the office',next:'Check availability.',status:'pending-confirmation',resolvedAt:null})
const first = occurrence('12'), next = occurrence('13')
function fixture(t: test.TestContext) {
  const home = mkdtempSync(join(tmpdir(),'reminder-operator-'))
  t.after(()=>rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'client'))
  const file = join(home,'client','reminder-occurrences.json')
  const write = (entries = [first,next])=>writeFileSync(file,JSON.stringify({version:1,entries}))
  write()
  const seat: ReminderSeat = {home,dataRoot:home,epoch:'epoch',reportAvailable:id=>id===first.id}
  const signal = new AbortController().signal
  return {home,file,write,seat,signal}
}
test('list and supporting report never invoke approval or resolve, and do not conflate names', async t => {
  const {file,seat,signal} = fixture(t), before = readFileSync(file,'utf8')
  const operator = new ReminderOperator({capture:()=>seat,confirm:async()=>assert.fail(),changed:()=>assert.fail(),openReport:async(home,id)=>({ok:true,home,windowId:'window',view:{screen:'reports',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],report:{id,part:'full'}}})})
  const listed = await operator.run({op:'list'},seat,signal)
  assert.ok(listed.ok && 'rows' in listed)
  assert.deepEqual(listed.rows.map(r=>[r.id,r.supportingReport]),[[first.id,first.id],[next.id,null]])
  assert.ok((await operator.run({op:'open',id:first.id},seat,signal)).ok)
  assert.deepEqual(await operator.run({op:'open',id:next.id},seat,signal),{ok:false,code:'unavailable'})
  assert.equal(readFileSync(file,'utf8'),before)
})
test('approval applies exact choice once, a replay or competing terminal choice reports the actual first result', async t => {
  const {file,seat,signal,home} = fixture(t)
  let approvals = 0, changed = 0
  const operator = new ReminderOperator({capture:()=>seat,confirm:async prompt=>{ approvals++; assert.match(prompt,new RegExp(first.id)); return true },changed:()=>{changed++},openReport:async()=>assert.fail()})
  const action = {op:'done',id:first.id} as const
  const answer = await operator.run(action,seat,signal)
  assert.ok(answer.ok && 'occurrence' in answer && answer.occurrence.status==='done')
  assert.ok(matchesReminderReceipt(action,answer,seat.home))
  const bytes = readFileSync(file,'utf8')
  for (const op of ['done','dismiss'] as const) {
    const replay = await operator.run({op,id:first.id},seat,signal)
    assert.ok(replay.ok && 'result' in replay && replay.result==='already-resolved' && replay.occurrence.status==='done')
  }
  assert.equal(approvals,1); assert.equal(changed,1)
  assert.equal(reminderState(home).entries[1]?.status,'pending-confirmation')
  assert.equal(readFileSync(file,'utf8'),bytes)
})
test('replacement, epoch change, denial and native competition during confirmation', async t => {
  for (const scenario of ['replacement','epoch','denied','competition'] as const) {
    const {write,home,seat,signal} = fixture(t)
    let current = seat
    const operator = new ReminderOperator({capture:()=>current,confirm:async()=>{
      if (scenario==='replacement') write([{...first,next:'Replacement'},next])
      if (scenario==='epoch') current = {...seat,epoch:'other'}
      if (scenario==='competition') resolveReminder(home,first.id,'dismissed')
      return scenario !== 'denied'
    },changed:()=>assert.fail(),openReport:async()=>assert.fail()})
    const result = await operator.run({op:'done',id:first.id},seat,signal)
    if (scenario==='competition') assert.ok(result.ok && 'result' in result && result.result==='already-resolved' && result.occurrence.status==='dismissed')
    else assert.deepEqual(result,{ok:false,code:scenario==='denied'?'cancelled':'stale'})
    assert.equal(reminderState(home).entries[0]?.status,scenario==='competition'?'dismissed':'pending-confirmation')
  }
})
test('no native delegate means no mutation; parser rejects approval flags and unknown identities', async t=>{
  const {seat,signal} = fixture(t)
  const operator = new ReminderOperator({capture:()=>seat,changed:()=>assert.fail(),openReport:async()=>assert.fail()})
  assert.deepEqual(await operator.run({op:'dismiss',id:first.id},seat,signal),{ok:false,code:'unavailable'})
  assert.throws(()=>parseReminderCommand(['done',first.title]))
  assert.throws(()=>parseReminderCommand(['done',first.id,'--approved']))
  assert.deepEqual(parseReminderCommand(['done',first.id,'--json']),{action:{op:'done',id:first.id},json:true})
})

test('a supporting report must be uniquely admitted, not guessed from title or synthesized', () => {
  const report = {id:first.id,title:first.title,body:'Supporting details.',outcome:'done'}
  assert.equal(reminderReportAvailable([report],first.id),true)
  assert.equal(reminderReportAvailable([report],next.id),false)
  assert.equal(reminderReportAvailable([report,report],first.id),false)
  assert.equal(reminderReportAvailable([{...report,body:'Nothing new.'}],first.id),false)
  assert.equal(reminderReportAvailable([{...report,body:undefined}],first.id),false)
})
test('disconnect before approval cannot record a choice; receipt cannot mislabel a competing terminal result', async t => {
  const {file,seat} = fixture(t), controller = new AbortController(), bytes = readFileSync(file,'utf8')
  const operator = new ReminderOperator({capture:()=>seat,confirm:async()=>{controller.abort();return true},changed:()=>assert.fail(),openReport:async()=>assert.fail()})
  assert.deepEqual(await operator.run({op:'done',id:first.id},seat,controller.signal),{ok:false,code:'stale'})
  assert.equal(readFileSync(file,'utf8'),bytes)
  const row = {id:first.id,title:first.title,dueAt:first.dueAt,deliveredAt:first.deliveredAt,status:'dismissed',resolvedAt:'2020-11-12T16:00:00.000Z',supportingReport:first.id}
  const result = {ok:true,home:seat.home,occurrence:row,requested:'done',result:'resolved'}
  assert.equal(matchesReminderReceipt({op:'done',id:first.id},result,seat.home),false)
  assert.equal(matchesReminderReceipt({op:'done',id:first.id},{...result,result:'already-resolved'},seat.home),true)
  assert.equal(matchesReminderReceipt({op:'done',id:next.id},{...result,result:'already-resolved'},seat.home),false)
  assert.equal(matchesReminderReceipt({op:'done',id:first.id},{...result,result:'already-resolved'},'other'),false)
})
