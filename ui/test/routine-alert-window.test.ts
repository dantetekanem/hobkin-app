import { expect, test } from 'bun:test'
import { RoutineAlertController, ROUTINE_ALERT_EXPIRY_MS, type RoutineAlert } from '../src/features/routine-alerts/controller.ts'
import { alertKey, routineAlertRow } from '../src/features/routine-alerts/projection.ts'
import { runAlertWindow, type AlertCapture, type AlertNavigation } from '../src/features/routine-alerts/window-driver.ts'
import { isAlertWindowAction,isAlertWindowView,matchesAlertWindowReceipt,parseAlertsWindow,type AlertWindowReceipt,type AlertWindowRow } from '../../packages/hobkin/src/cli/alerts-window-contract.mjs'

const now=100_000_000
const signal:RoutineAlert={routineId:'routine-a',runId:'run-a',blockId:'block-a',driftId:'drift-a',title:'Fixture alert',body:'Still?',at:now}
const preference={routineId:'routine-a',enabled:true,approvedAt:now-1,chime:true}
const row=routineAlertRow('fixture-seat',signal,preference,'banner',now)
const receipt=(op:AlertWindowReceipt['op']):AlertWindowReceipt=>({op,home:'fixture-home',connection:3,permission:'prompt',sound:true,quietHours:{enabled:true,start:'22:00',end:'08:00',suppressingChime:true},routines:[preference],rows:[row],navigation:null})
const view=(alerts:AlertWindowReceipt)=>({screen:'alerts',revision:1,visible:true,focus:null,overlay:null,selection:null,alerts})

test('closed alert grammar and receipt correlation never report a human answer',()=>{
  expect(parseAlertsWindow('alerts',['status','--json'])).toEqual({action:{kind:'alerts',op:'status'},json:true})
  expect(parseAlertsWindow('alerts',['list'])).toEqual({action:{kind:'alerts',op:'list'},json:false})
  expect(parseAlertsWindow('open',['alert',row.id])).toEqual({action:{kind:'alerts',op:'open',id:row.id},json:false})
  expect(parseAlertsWindow('alerts',['respond',row.id,'still'])).toEqual({action:{kind:'alerts',op:'respond',id:row.id,response:'still'},json:false})
  for(const bad of [['permission','grant'],['respond',row.id,'allow'],['respond',row.id,'still','--approved'],['open',row.id]])expect(()=>parseAlertsWindow('alerts',bad)).toThrow()
  expect(isAlertWindowAction({kind:'alerts',op:'respond',id:row.id,response:'still',confirmed:true})).toBe(false)
  const action={kind:'alerts',op:'respond',id:row.id,response:'still'}
  const handoff={...receipt('respond'),navigation:{id:row.id,status:'human-handoff' as const,response:'still' as const,effect:'focus-answer' as const}}
  expect(isAlertWindowView(view(handoff))).toBe(true)
  expect(matchesAlertWindowReceipt(action,view(handoff))).toBe(true)
  expect(matchesAlertWindowReceipt({...action,response:'end'},view(handoff))).toBe(false)
  expect(isAlertWindowView(view({...handoff,navigation:{...handoff.navigation,effect:'local-dismiss'}}))).toBe(false)
  for (const [response,effect] of [['snooze','local-snooze'],['end','focus-answer']] as const) {
    expect(matchesAlertWindowReceipt({...action,response},view({...handoff,navigation:{...handoff.navigation,response,effect}}))).toBe(true)
  }
  expect(isAlertWindowView(view({...handoff,navigation:{...handoff.navigation,status:'answered'} as never}))).toBe(false)
  expect(isAlertWindowView(view({...receipt('status'),permission:'granted',rows:[{...row,responses:['dismiss']}]}))).toBe(false)
  expect(isAlertWindowView(view(receipt('list')))).toBe(true)
  expect(isAlertWindowView({...view(receipt('status')),visible:false})).toBe(true)
  expect(isAlertWindowView({...view(handoff),visible:false})).toBe(false)
})

test('ids bind to each exact run, block, drift, timestamp, kind and connection; expiry and approval are distinct',()=>{
  for(const changed of [{runId:'run-b'},{blockId:'block-b'},{driftId:'drift-b'},{at:now+1},{kind:'routine' as const}])expect(routineAlertRow('fixture-seat',{...signal,...changed},preference,'banner',now+1).id).not.toBe(row.id)
  expect(routineAlertRow('next-seat',signal,preference,'banner',now).id).not.toBe(row.id)
  expect(routineAlertRow('fixture-seat',signal,preference,'banner',now+ROUTINE_ALERT_EXPIRY_MS)).toMatchObject({state:'expired',responses:[]})
  expect(routineAlertRow('fixture-seat',signal,{...preference,approvedAt:null},'banner',now)).toMatchObject({state:'unapproved',responses:[]})
  expect(routineAlertRow('fixture-seat',signal,preference,null,now)).toMatchObject({state:'not-offered',responses:[]})
  expect(routineAlertRow('fixture-seat',{...signal,kind:'routine'},preference,'pending',now)).toMatchObject({state:'pending',responses:['dismiss']})
})

test('local reveal is navigation of a pending occurrence; no receipt, second chime, answer, or successor action',()=>{
  let latest:RoutineAlert=signal, clock=now, writes=0,chimes=0
  const data=new Map<string,string>(), banners:(RoutineAlert|null)[]=[]
  const controller=new RoutineAlertController({homeId:'fixture',storage:{getItem:key=>data.get(key)??null,setItem:(key,value)=>{writes++;data.set(key,value)}}, preferences:()=>preference,enabled:()=>true,active:alert=>alert.runId===latest.runId,focused:()=>false,now:()=>clock,banner:row=>{banners.push(row)},notify:()=>{},chime:()=>{chimes++}})
  expect(controller.deliver(signal)).toBe(true)
  expect(controller.offered(signal)).toBe('pending')
  expect(writes).toBe(1)
  expect(controller.reveal(signal)).toBe(true)
  expect(controller.offered(signal)).toBe('banner')
  expect(banners).toEqual([signal])
  expect([writes,chimes]).toEqual([1,0])
  latest={...signal,runId:'run-b',driftId:'drift-b'}
  controller.reconcile()
  expect(controller.reveal(signal)).toBe(false)
  expect(controller.act('still-on-task',signal)).toBe(false)
  expect(controller.deliver(latest)).toBe(true)
  expect(controller.reveal(signal)).toBe(false)
  expect(controller.offered(latest)).toBe('pending')
  clock+=ROUTINE_ALERT_EXPIRY_MS
  expect(controller.offered(latest)).toBeNull()
  expect(controller.reveal(latest)).toBe(false)
  expect(controller.act('end',latest,true)).toBe(false)
})

function fakeWindow(initial:AlertWindowRow[]) {
  const state={seat:'fixture-seat',rows:initial,navigationAllowed:true,shown:true,mayAct:true,paint:()=>{},focus:()=>{}}
  const calls:string[]=[]
  const ports:AlertNavigation<AlertCapture>={capture:op=>({seat:state.seat,receipt:{...receipt(op),rows:state.rows}}),canNavigate:()=>state.navigationAllowed,reveal:(_,target)=>{calls.push(`reveal:${target.id}`);if('responses' in target&&target.state==='pending')state.rows=state.rows.map(r=>r===target?{...target,state:'banner'}:r);return true},painted:async()=>{state.paint()},shown:()=>state.shown,focus:(_,target,response)=>{calls.push(`focus:${target.id}:${response}`);state.focus();return true}}
  return {state,calls,run:(action:Parameters<typeof runAlertWindow>[0])=>runAlertWindow(action,ports,()=>state.mayAct)}
}

test('read-only status/list do not navigate or change cached permission, approval, chime or quiet hours',async()=>{
  const f=fakeWindow([row])
  f.state.navigationAllowed=false
  for(const op of ['status','list'] as const){
    const seen=await f.run({kind:'alerts',op})
    expect(seen).toEqual(receipt(op))
  }
  expect(f.calls).toEqual([])
})

test('responses focus only the exact offered native control, never report a submitted answer',async()=>{
  const generic=routineAlertRow('fixture-seat',{...signal,kind:'routine'},preference,'pending',now)
  const f=fakeWindow([{...row,state:'pending'},generic])
  for(const [target,response,effect] of [[row,'still','focus-answer'],[row,'end','focus-answer'],[row,'snooze','local-snooze'],[generic,'dismiss','local-dismiss']] as const){
    const result=await f.run({kind:'alerts',op:'respond',id:target.id,response})
    expect(result.navigation).toEqual({id:target.id,status:'human-handoff',response,effect})
  }
  expect(f.calls).toEqual([`reveal:${row.id}`,`focus:${row.id}:still`,`reveal:${row.id}`,`focus:${row.id}:end`,`reveal:${row.id}`,`focus:${row.id}:snooze`,`reveal:${generic.id}`,`focus:${generic.id}:dismiss`])
  await expect(f.run({kind:'alerts',op:'respond',id:generic.id,response:'end'})).rejects.toThrow()
  expect(f.calls).toHaveLength(8)
})

test('stale, expired, replaced, disconnected and user-interrupted occurrences refuse before focus or receipt',async()=>{
  const action={kind:'alerts',op:'respond',id:row.id,response:'end'} as const
  for (const mutate of [(f:ReturnType<typeof fakeWindow>)=>{f.state.rows=[routineAlertRow('fixture-seat',{...signal,runId:'successor'},preference,'banner',now)]},(f:ReturnType<typeof fakeWindow>)=>{f.state.rows=[{...row,state:'expired',responses:[]}]},(f:ReturnType<typeof fakeWindow>)=>{f.state.seat='different-seat'},(f:ReturnType<typeof fakeWindow>)=>{f.state.mayAct=false},(f:ReturnType<typeof fakeWindow>)=>{f.state.navigationAllowed=false},(f:ReturnType<typeof fakeWindow>)=>{f.state.shown=false}]){
    const f=fakeWindow([row]);f.state.paint=()=>mutate(f)
    await expect(f.run(action)).rejects.toThrow()
    expect(f.calls).toEqual([`reveal:${row.id}`])
  }
  const f=fakeWindow([row]);f.state.focus=()=>{f.state.rows=[]}
  await expect(f.run(action)).rejects.toThrow()
  expect(f.calls).toEqual([`reveal:${row.id}`,`focus:${row.id}:end`])
})

test('notification opens are exact question/item/agent/review destinations, never alert responses',async()=>{
  const rows=(['question','item','hobkin','review'] as const).map(kind=>({id:alertKey('fixture-seat',[kind]),kind,title:'Fixture only',body:'Fixture',needId:kind==='item'?'exact-item':kind,reach:'chime' as const,destination:kind==='question'?{to:kind}:{to:kind,id:`exact-${kind}`}})) as AlertWindowRow[]
  const f=fakeWindow(rows)
  for(const target of rows){
    expect((await f.run({kind:'alerts',op:'open',id:target.id})).navigation).toEqual({id:target.id,status:'revealed'})
    await expect(f.run({kind:'alerts',op:'respond',id:target.id,response:'still'})).rejects.toThrow()
  }
  expect(f.calls).toEqual(rows.map(r=>`reveal:${r.id}`))
})
