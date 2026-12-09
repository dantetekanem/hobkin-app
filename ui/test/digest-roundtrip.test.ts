import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { ChatMessage } from '#shared/protocol/snapshot.ts'
import { readFileSync } from 'node:fs'
import { reviewStore } from '../../host/src/review/store.ts'
import { targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewList } from '#shared/review/status.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'
const cli=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('public CLI opens exact recorded digest and chooses its mounted category, never a missing row', {timeout:30000}, async t=>{
  const home=temporaryDirectory(t); let turns=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{turns++;return {text:'unexpected'}}}})
  const page=mountedPage()
  const priorObserver=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver'), priorLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  if(!priorLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const {useReports}=await import('../src/features/reports/store.ts')
  const {commitReportList}=await import('../src/features/reports/report-browse-binding.ts')
  const prev=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState(),useReports.getState()] as const
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  afterTest(t,()=>{useView.setState(prev[0]);useSetup.setState(prev[1]);useTour.setState(prev[2]);useVoice.setState(prev[3]);hostStore.setState(prev[4],true);useReports.setState(prev[5],true);if(priorObserver)Object.defineProperty(globalThis,'MutationObserver',priorObserver);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!priorLocation)Reflect.deleteProperty(globalThis,'location')})
  let state=initialHostState,ready!:()=>void
  const live=new Promise<void>(resolve=>{ready=resolve})
  const check=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>{state=applyHostMessage(state,m);check()},onLink:l=>{state=applyLink(state,l);check()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop());connection.start();await live
  const digest=(id:string,category:string):ChatMessage=>({id,role:'notice',content:'Same digest',at:'2026-01-01T00:00:00Z',digest:{items:[{id:'missing',category,level:'P2',content:'Fixture unavailable',foldedCount:3}]}})
  const old=digest('notice:digest:first','finances'),next=digest('notice:digest:second','calendar'),dup=digest('notice:digest:duplicate','code')
  hostStore.setState({...state,messages:[old,next,dup,dup]},true)
  const committed=useView.subscribe((view,before)=>{
    if(view.screen==='digest' && (view.digestId!==before.digestId || before.screen!=='digest')){
      const id=view.digestId!;page.mount('digest',id);const row=hostStore.getState().messages.find(r=>r.id===id)!
      Object.assign(page.content().firstElementChild!.dataset,{uiDriveEntityKind:'digest',uiDriveEntityId:id})
      const category=row.digest!.items[0]!.category!
      const button=page.mark('category','button',{'data-digest-action':'category','data-digest-target':category})
      Object.assign(button,{click:()=>{const reports=useReports.getState();reports.close();reports.setRoutine(null);reports.setKind('all');reports.setTitle('');reports.setCategory(category);useView.getState().openScreen('reports')}})
    }else if(view.screen==='reports'&&before.screen!=='reports'){
      page.mount('reports');page.content().firstElementChild!.attrs.delete('data-ui-drive-selection')
      const root=page.mark('reports-root','region',{'data-report-drive-root':''}),s=useReports.getState()
      commitReportList(root as unknown as HTMLElement,{reports:s.inbox.reports,filtered:[],kind:'all',category:s.category,routine:s.routineId,title:s.title,counts:{all:0,scheduled:0,done:0},categories:[],rows:[],remaining:0,selected:null,chooseTitle:()=>{},more:()=>{}})
    }
  });afterTest(t,committed)
  const run=async(...args:string[])=>{const child=spawn(process.execPath,[cli,...args,'--json','--home',home],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']});const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));const [status]=await once(child,'close');return{status,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}}
  const ok=async(...args:string[]):Promise<UiDriveView>=>{const r=await run(...args);assert.equal(r.status,0,r.err);return JSON.parse(r.out).view}
  const fail=async(...args:string[])=>assert.notEqual((await run(...args)).status,0)
  await fail('open','digest',dup.id);await fail('open','digest','notice:digest:unknown')
  assert.equal((await ok('open','digest',old.id)).selectedEntity?.id,old.id)
  const controls=(await ok('ui','read')).controls!;assert.equal(controls.filter(c=>c.label.startsWith('See in Reports:')).length,1);assert.equal(controls.some(c=>c.label.startsWith('Open report:')),false)
  const stale=controls.find(c=>c.label==='See in Reports: finances')!.ref
  assert.equal((await ok('open','digest',next.id)).selectedEntity?.id,next.id)
  await fail('ui','choose',stale,'open')
  const category=(await ok('ui','read')).controls!.find(c=>c.label==='See in Reports: calendar')!.ref
  assert.equal((await ok('ui','choose',category,'open')).screen,'reports');assert.equal(useReports.getState().category,'calendar');assert.equal(turns,0)
})

test('public CLI opens prepared review at its listed head and focuses the exact memory from one digest', {timeout:30000}, async t=>{
  const home=temporaryDirectory(t); let turns=0
  const host=await hostFor(t,{root:home,keychain:false,integrationFolder:[],scripted:{reply:()=>{turns++;return {text:'unexpected'}}}})
  const reviewId='pr:fixture/shop/17', otherReviewId='pr:fixture/shop/18'
  const sample=JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
  const files=JSON.parse(readFileSync(new URL('../src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
  for(const id of [reviewId,otherReviewId]) reviewStore(home).write(targetOfReviewId(id)!,{...sample,id},files)
  const reader=await Client.connect(host);afterTest(t,()=>reader.close())
  const reviews=await reader.run<ReviewList>('review.list')
  const prepared=reviews.reviews.find(row=>row.id===reviewId)!
  assert.equal(prepared.state,'ready');assert.equal(prepared.head,sample.change.head)
  const page=mountedPage()
  const priorObserver=Object.getOwnPropertyDescriptor(globalThis,'MutationObserver'), priorLocation=Object.getOwnPropertyDescriptor(globalThis,'location')
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  if(!priorLocation)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useView}=await import('../src/app/view-store.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const {useReports}=await import('../src/features/reports/store.ts')
  const {memoryStore,openMemory}=await import('../src/features/memory/use-memories.ts')
  const {createReviewLoader}=await import('../src/features/review/loader.ts')
  const {createReviewMemory}=await import('../src/features/review/state/memory.ts')
  const memoryBefore=memoryStore.getState();afterTest(t,()=>memoryStore.setState(memoryBefore,true))
  const prev=[useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState(),useReports.getState()] as const
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]});useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  afterTest(t,()=>{useView.setState(prev[0]);useSetup.setState(prev[1]);useTour.setState(prev[2]);useVoice.setState(prev[3]);hostStore.setState(prev[4],true);useReports.setState(prev[5],true);if(priorObserver)Object.defineProperty(globalThis,'MutationObserver',priorObserver);else Reflect.deleteProperty(globalThis,'MutationObserver');if(!priorLocation)Reflect.deleteProperty(globalThis,'location')})
  let state=initialHostState,ready!:()=>void
  const live=new Promise<void>(resolve=>{ready=resolve})
  const check=()=>{if(isLive(state)&&state.snapshotReady&&state.snapshot.connection==='connected')ready()}
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:m=>{state=applyHostMessage(state,m);check()},onLink:l=>{state=applyLink(state,l);check()},createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop());connection.start();await live
  const memory='fixture-memory-two', otherMemory='fixture-memory-one'
  const list={memories:[{name:otherMemory,description:'Same description'},{name:memory,description:'Same description'}]}
  const notice:ChatMessage={id:'notice:digest:destinations',role:'notice',content:'Synthetic destinations',digest:{items:[
    {id:'notice:review',content:'Synthetic prepared review',review:reviewId},
    {id:'notice:memory',content:'Synthetic memory updated',memory:{name:memory,change:'fixture-change',did:'changed'}},
  ]}}
  hostStore.setState({...state,messages:[notice]},true)
  memoryStore.setState({list})
  let stage: 'waiting' | 'changed' | 'prepared' = 'waiting'
  let landedReview:Review|undefined
  let loading:Promise<void>|undefined
  const committed=useView.subscribe((view,before)=>{
    if(view.screen==='digest'&&before.screen!=='digest'){
      page.mount('digest',notice.id)
      Object.assign(page.content().firstElementChild!.dataset,{uiDriveEntityKind:'digest',uiDriveEntityId:notice.id})
      const reviewButton=page.mark('review','button',{'data-digest-action':'review','data-digest-target':reviewId,'data-digest-row':'0','data-digest-review-head':prepared.head!})
      Object.assign(reviewButton,{click:()=>useView.getState().openReviewFor(reviewId)})
      const memoryButton=page.mark('memory','button',{'data-digest-action':'memory','data-digest-target':memory,'data-digest-row':'1'})
      Object.assign(memoryButton,{click:()=>openMemory(memory)})
    }else if(view.screen==='review'&&before.screen!=='review'){
      // The outer screen commits first, before the actual prepared review loads.
      const id=view.openReview!;page.mount('review',id)
      Object.assign(page.content().firstElementChild!.dataset,{uiDriveEntityKind:'review',uiDriveEntityId:id})
      const loader=createReviewLoader({id,scope:'fixture',memory:createReviewMemory(),command:(name,args)=>{
        assert.ok(name==='review.status'||name==='review.get',`Opening a prepared review must not issue ${name}`)
        return reader.run(name,args)
      }})
      loading=loader.load().then(()=>{
        const loaded=loader.getState();assert.equal(loaded.status,'ready',loaded.error??undefined);assert.ok(loaded.review)
        landedReview=loaded.review
        if(stage!=='waiting') page.mark('loaded-review','region',{'data-digest-loaded-review':loaded.review.id,'data-digest-loaded-head':stage==='changed'?'f'.repeat(40):loaded.review.change.head})
      }).finally(loader.dispose)
    }else if(view.screen==='memory'&&before.screen!=='memory'){
      page.mount('memory');page.content().firstElementChild!.attrs.delete('data-ui-drive-selection')
      const seek=memoryStore.getState().seek
      const rows=list.memories.map(row=>({row,node:page.mark(row.name,'article',{'data-memory':row.name})}))
      for(const {row,node} of rows) node.dataset.memory=row.name
      rows.find(({row})=>row.name===seek)?.node.focus()
      memoryStore.sought()
    }
  });afterTest(t,committed)
  const run=async(...args:string[])=>{const child=spawn(process.execPath,[cli,...args,'--json','--home',home],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH??''},stdio:['ignore','pipe','pipe']});const out:Buffer[]=[],err:Buffer[]=[];child.stdout.on('data',b=>out.push(b));child.stderr.on('data',b=>err.push(b));const [status]=await once(child,'close');return{status,out:Buffer.concat(out).toString(),err:Buffer.concat(err).toString()}}
  const ok=async(...args:string[]):Promise<UiDriveView>=>{const r=await run(...args);assert.equal(r.status,0,r.err);return JSON.parse(r.out).view}
  assert.equal((await ok('open','digest',notice.id)).selectedEntity?.id,notice.id)
  const reviewRef=async()=>{const row=(await ok('ui','read')).controls!.find(c=>c.label==='Open review: item 1');assert.ok(row);return row.ref}
  for(const unavailable of ['waiting','changed'] as const){
    stage=unavailable
    const refused=await run('ui','choose',await reviewRef(),'open');await loading
    assert.notEqual(refused.status,0,`The ${unavailable} stage is not a landing`)
    await ok('open','digest',notice.id)
  }
  stage='prepared'
  const result=await ok('ui','choose',await reviewRef(),'open');await loading
  assert.equal(result.selectedEntity?.kind,'review');assert.equal(useView.getState().openReview,reviewId)
  assert.equal(landedReview?.id,reviewId);assert.equal(landedReview?.change.head,prepared.head)
  await ok('open','digest',notice.id)
  const item=(await ok('ui','read')).controls!.find(c=>c.label==='See memory: item 2')!
  assert.ok(item)
  assert.equal((await ok('ui','choose',item.ref,'open')).screen,'memory')
  assert.equal(page.activeElement().getAttribute('data-memory'),memory)
  assert.equal(memoryStore.getState().seek,null)
  assert.equal(memoryStore.getState().list,list)
  assert.equal(turns,0)
})
