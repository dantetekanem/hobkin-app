import { test } from 'node:test'
import assert from 'node:assert/strict'
import { driveNativeWindow } from '../src/app/native-window.ts'
import { matchesNativeWindow, isNativeWindowAction, type NativeWindowReceipt, type NativeWindowAction } from 'hobkin/src/cli/native-window-contract.mjs'

const view=(nativeWindow:NativeWindowReceipt)=>({screen:'native-window',revision:1,visible:nativeWindow.state.visible,focus:null,overlay:null,selection:null,nativeWindow})
test('main window drives only exact operations, close hides and menu handoff changes no native state',async()=>{
 let state={visible:true,focused:true,minimized:false,maximized:false,fullscreen:false}
 let recovery:NativeWindowReceipt['recovery']='offline-paused'
 const calls:string[]=[]
 let retryCalls=0,live=true
 const port={shell:async(op:string,enabled?:boolean)=>{
  calls.push(op)
  if(op==='hide')state={...state,visible:false,focused:false}
  if(op==='show')state={...state,visible:true,minimized:false}
  if(op==='focus')state={...state,focused:true,minimized:false}
  if(op==='fullscreen')state={...state,fullscreen:enabled===true}
  if(op==='maximize')state={...state,maximized:true}
  if(op==='minimize')state={...state,minimized:true,focused:false}
  return state
 },recovery:()=>recovery,retry:()=>{retryCalls++;recovery='offline-retrying';return true}}
 const run=async(action:NativeWindowAction)=>{const result=await driveNativeWindow(action,()=>live,port);assert.ok(matchesNativeWindow(action,view(result)));return result}
 for(const op of ['status','hide','show','focus','minimize','show','maximize','retry'] as const)await run({kind:'native-window',op})
 await run({kind:'native-window',op:'fullscreen',enabled:true})
 await run({kind:'native-window',op:'fullscreen',enabled:false})
 for(const target of ['file-close','window-close','quit','copy','move','permissions'])assert.equal((await run({kind:'native-window',op:'menu',target})).effect,'human-handoff')
 assert.deepEqual(calls.filter(x=>x!=='status'),['hide','show','focus','minimize','show','maximize','fullscreen','fullscreen'])
 assert.equal(retryCalls,1)
 await assert.rejects(run({kind:'native-window',op:'retry'}),/unavailable/)
 live=false;await assert.rejects(run({kind:'native-window',op:'show'}),/stale/)
 assert.equal(isNativeWindowAction({kind:'native-window',op:'menu',target:['quit']}),false)
 assert.equal(isNativeWindowAction({kind:'native-window',op:'hide',label:'other'}),false)
})

test('no native acknowledgment after disconnect and no recovery assertion from handoff',async()=>{
 let live=true;const calls:string[]=[]
 const state={visible:true,focused:true,minimized:false,maximized:false,fullscreen:false}
 const port={shell:async(op:string)=>{calls.push(op);if(op==='hide')live=false;return {...state,visible:op!=='hide'}},recovery:()=> 'ready' as const,retry:()=>false}
 await assert.rejects(driveNativeWindow({kind:'native-window',op:'hide'},()=>live,port),/stale/)
 assert.deepEqual(calls,['status','hide'])
 await assert.rejects(driveNativeWindow({kind:'native-window',op:'reload'},()=>true,port),/unavailable/)
 const requested=await driveNativeWindow({kind:'native-window',op:'reload'},()=>true,{...port,canReload:()=>true});assert.equal(requested.effect,'reload-requested');assert.equal(requested.route,null)
 const result=await driveNativeWindow({kind:'native-window',op:'reload'},()=>true,{...port,recovery:()=> 'window-error'})
 assert.equal(result.effect,'human-handoff');assert.match(result.route!,/disconnect/)
 assert.equal(matchesNativeWindow({kind:'native-window',op:'reload'},view({...result,effect:'applied'})),false)
})

test('window adapter can attest hidden status without exposing other UI, and disconnect revokes a pending result',async()=>{
 const {createUiDrive}=await import('../src/app/ui-drive.ts')
 const state={visible:false,focused:false,minimized:false,maximized:false,fullscreen:false}
 let visible=false,wire=true,disconnect=false
 const drive=createUiDrive({observe:()=>({screen:'home',routeKey:'home',owner:{},visible,focus:null,overlay:null,selection:null,controls:[]}),currentScreen:()=> 'home',navigate:()=>assert.fail('unexpected navigation'),subscribeView:()=>()=>{},wait:async()=>{},
  driveNativeWindow:async(action,mayAct)=>{
   assert.ok(mayAct())
   if(action.op==='show'){visible=true;if(disconnect)wire=false}
   return {op:action.op,state:{...state,visible},effect:action.op==='status'?'observed':'applied',recovery:'ready',route:null}
  },
  driveAlerts:async(action)=>({op:action.op,home:'/fixture',connection:1,permission:'prompt',sound:true,quietHours:{enabled:false,start:'22:00',end:'08:00',suppressingChime:false},rows:[],routines:[],navigation:null}),
  driveUpdate:async()=>({op:'status',source:'packaged',version:'1.0.0',readiness:'ready',readyVersion:'1.1.0',sourceState:null}),
 })
 const run=(action:Parameters<typeof drive.run>[0])=>drive.run(action,undefined,()=>wire)
 for(const action of [{kind:'native-window',op:'status'},{kind:'alerts',op:'status'},{kind:'update-window',op:'status'}] as const){
  const result=await run(action);assert.ok(result.ok);assert.equal(result.view.visible,false)
 }
 const blocked=await run({kind:'alerts',op:'open',id:'alert:fixture'});assert.equal(blocked.ok,false)
 disconnect=true
 const interrupted=await run({kind:'native-window',op:'show'});assert.deepEqual(interrupted,{ok:false,error:{code:'stale',message:'The window or its view has changed.'}})
 drive.dispose()
})

test('reload conservatively protects drafts, unmounted agent drafts, editors, active voice and unknown surfaces',async()=>{
 const {cleanReloadWindow}=await import('../src/app/native-window.ts')
 const {hasAgentDrafts,changeAgentDraft}=await import('../src/features/work/use-agent-draft.ts')
 const clean={mounted:true,screen:'home',blocked:false,draft:false,agentDraft:false,voice:false,editing:false}
 assert.equal(cleanReloadWindow(clean),true)
 for(const flag of ['blocked','draft','agentDraft','voice','editing'] as const)assert.equal(cleanReloadWindow({...clean,[flag]:true}),false,flag)
 assert.equal(cleanReloadWindow({...clean,mounted:false}),false)
 for(const screen of ['connect','settings','routines','review','integration-screen','canvas','unknown'])assert.equal(cleanReloadWindow({...clean,screen}),false,screen)
 changeAgentDraft('fixture-hidden-draft','unsent text')
 try{assert.equal(cleanReloadWindow({...clean,agentDraft:hasAgentDrafts()}),false)}finally{changeAgentDraft('fixture-hidden-draft','')}
 assert.equal(cleanReloadWindow({...clean,agentDraft:hasAgentDrafts()}),true)
})

test('an accepted reload capability is single-use and specific to the exact active request signal',async()=>{
 const {createUiDrive}=await import('../src/app/ui-drive.ts')
 let count=0
 const owner={}
 const drive=createUiDrive({observe:()=>({screen:'home',routeKey:'home',owner,visible:true,focus:null,overlay:null,selection:null,controls:[]}),currentScreen:()=> 'home',navigate:()=>assert.fail('unexpected navigation'),subscribeView:()=>()=>{},wait:async()=>{},canReload:()=>true,reloadWindow:()=>{count++},
  driveNativeWindow:async()=>({op:'reload',state:{visible:true,focused:true,fullscreen:false,minimized:false,maximized:false},recovery:'ready',effect:'reload-requested',route:null}),
 })
 const signal=new AbortController(),foreign=new AbortController()
 const result=await drive.run({kind:'native-window',op:'reload'},signal.signal,()=>true);assert.ok(result.ok)
 drive.finishReload(foreign.signal,()=>true);assert.equal(count,0)
 drive.finishReload(signal.signal,()=>true);drive.finishReload(signal.signal,()=>true);assert.equal(count,1)
 const another=new AbortController()
 assert.ok((await drive.run({kind:'native-window',op:'reload'},another.signal,()=>true)).ok)
 drive.dispose();drive.finishReload(another.signal,()=>true);assert.equal(count,1)
})

test('alert open can address the sole actual question sheet without exposing its inert underlying window',async()=>{
 const {createUiDrive}=await import('../src/app/ui-drive.ts')
 const id='alert:fixture-question',seen:string[]=[]
 let stack: ('question'|'dialog')[]=['question']
 const drive=createUiDrive({observe:()=>({screen:'home',routeKey:'home',owner:null,visible:true,focus:'overlay',overlay:'dialog',overlayStack:stack,selection:null,controls:[]}),currentScreen:()=> 'home',navigate:()=>assert.fail('unexpected navigation'),subscribeView:()=>()=>{},wait:async()=>{},
  driveAlerts:async(action)=>{seen.push(action.op);return {op:action.op,home:'/fixture',connection:1,permission:'prompt',sound:true,quietHours:{enabled:false,start:'22:00',end:'08:00',suppressingChime:false},rows:[{id,kind:'question',title:'Question',body:'',needId:'question',destination:{to:'question'},reach:'cue'}],routines:[],navigation:{id,status:'revealed'}}},
 })
 assert.ok((await drive.run({kind:'alerts',op:'open',id})).ok)
 assert.equal((await drive.run({kind:'alerts',op:'respond',id,response:'still'})).ok,false)
 stack=['question','dialog'];assert.equal((await drive.run({kind:'alerts',op:'open',id})).ok,false)
 assert.deepEqual(seen,['open']);drive.dispose()
})
