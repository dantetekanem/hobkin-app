import {test} from 'node:test'
import assert from 'node:assert/strict'
import {mountedActionWindow} from '../src/app/action-window.ts'
import {useView} from '../src/app/view-store.ts'
import {remembered} from '../src/app/location.ts'
import {hostStore} from '../src/lib/host/client.ts'
import {initialHostState} from '../src/lib/host/state.ts'
import {useActionItems} from '../src/features/actions/store.ts'
import {useReportReply} from '../src/features/reports/reply.ts'
import {hostRows} from '../src/features/actions/host.ts'
import {bindActionCard,bindActionScreen,bindLocalTest} from '../src/features/actions/drive-binding.ts'
import type {UiDriveObservation} from '../src/app/ui-drive.ts'
import type {WaitingRow} from '../src/features/actions/items.ts'

const filed={id:'deploy',key:null,from:'fixture',question:'Deploy fixture?',tldr:'Deploy fixture?',choices:[{value:'later',label:'Later'},{value:'deploy',label:'Deploy'}],answerTo:{kind:'deploy',slug:'rpsleague'},recommended:null,why:null,changed:null,at:'2026-01-01T00:00:00Z'}

test('only the drawn committed card can attach an unsent discussion or attest the displayed local-test preview',t=>{
  const original=Object.getOwnPropertyDescriptor(globalThis,'CSS')
  if(!original)Object.defineProperty(globalThis,'CSS',{configurable:true,value:{escape:(value:string)=>value}})
  const priorView=useView.getState()
  const previous=useActionItems.getState(), priorReply=useReportReply.getState().report, priorRemembered=remembered.getState().action
  t.after(()=>{useView.setState(priorView,true);hostStore.setState(initialHostState,true);useActionItems.setState(previous,true);useReportReply.setState({report:priorReply});remembered.setState({action:priorRemembered});if(!original)Reflect.deleteProperty(globalThis,'CSS')})
  hostStore.setState({...initialHostState,home:'/fixture',link:'open',owner:{state:'live',limits:{images:4,imageBytes:1000000}},snapshotReady:true,snapshot:{connection:'connected',decisions:[filed]}},true)
  const rows=hostRows({decisions:[filed]})
  useActionItems.setState({sample:false,rows,answering:[]})
  remembered.setState({action:'deploy'})
  let discussions=0,refreshes=0
  const node=()=>({scrollIntoView(){},focus(){}}) as unknown as HTMLElement
  const page={activeElement:null as HTMLElement|null}
  const guide=Object.assign(node(),{getAttribute:()=>'/fixture/walk.md',ownerDocument:page,focus(){page.activeElement=this as unknown as HTMLElement}})
  const summary=node(),details=Object.assign(node(),{open:true,querySelector:(selector:string)=>selector==='summary'?summary:guide})
  const card=Object.assign(node(),{querySelector:()=>details})
  const root=Object.assign(node(),{querySelectorAll:()=>[card]})
  const owner=Object.assign(node(),{querySelector:()=>root})
  bindActionScreen(root,rows)
  bindActionCard(card,{row:rows[0]!,discuss:()=>{discussions++;useReportReply.getState().attach({id:'deploy',kind:'item',title:'Fixture'})}})
  const info={repo:'/fixture',head:'a'.repeat(40),candidate:'b'.repeat(40),dirty:true,guides:['/fixture/setup.md','/fixture/walk.md']}
  const labels=['Prepare, start and stop locally','Browser walkthrough']
  bindLocalTest(details,{generation:1,loading:false,info,labels,refresh(){refreshes++}})
  const observation:UiDriveObservation={screen:'actions',routeKey:'actions',owner,visible:true,focus:null,overlay:null,selection:'actions:deploy',controls:[]}
  const open=mountedActionWindow((element):element is HTMLElement=>!!element)
  useView.getState().openProject('rpsleague')
  const opened=open({kind:'actions-window',op:'open',id:'deploy'},{...observation,screen:'project',routeKey:'project:rpsleague',selection:'project:rpsleague'},()=>true)!
  const first=opened(observation);const selected=first==='pending'?opened(observation):first;assert.ok(typeof selected==='object'&&selected.rows[0]?.id==='deploy');assert.equal(useView.getState().screen,'actions');assert.equal(discussions,0)
  const discussion=open({kind:'actions-window',op:'discuss',id:'deploy'},observation,()=>true)!
  assert.ok(discussion(observation)!=='unavailable');assert.equal(discussions,1)
  assert.equal(useReportReply.getState().report?.id,'deploy')
  const local=open({kind:'actions-window',op:'local-test',id:'deploy',part:'guide-2'},observation,()=>true)!
  const proof=local(observation);assert.ok(typeof proof==='object'&&proof.preview?.status==='ready')
  assert.equal(proof.preview.focusedGuide,2);assert.equal(proof.preview.dirty,true);assert.equal(page.activeElement,guide)
  const refresh=open({kind:'actions-window',op:'local-test',id:'deploy',part:'refresh'},observation,()=>true)!
  assert.equal(refresh(observation),'pending');assert.equal(refreshes,1)
  bindLocalTest(details,{generation:2,loading:true,info:null,labels,refresh(){refreshes++}})
  assert.equal(refresh(observation),'pending')
  bindLocalTest(details,{generation:2,loading:false,info,labels,refresh(){refreshes++}})
  assert.equal(typeof refresh(observation),'object')
  const back=open({kind:'actions-window',op:'local-test',id:'deploy',part:'back'},observation,()=>true)!
  assert.deepEqual((back(observation) as {preview:unknown}).preview,{status:'closed'});assert.equal(details.open,false)
  const pending=open({kind:'actions-window',op:'discuss',id:'deploy'},observation,()=>true)!
  useActionItems.setState({rows:[{...rows[0]!,summary:'Replacement'} as WaitingRow]})
  assert.equal(pending(observation),'unavailable');assert.equal(discussions,1)
})
