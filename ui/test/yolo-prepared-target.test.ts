import {test} from 'node:test'
import assert from 'node:assert/strict'
import {hostStore} from '../src/lib/host/client.ts'
import {useView} from '../src/app/view-store.ts'
import {mountedYoloChoices} from '../src/app/yolo-choices.ts'
import {mountedPage} from './mounted-page-fixture.ts'
import {sampleWork} from '../src/features/work/sample.ts'
import {SAMPLE_YOLO} from '../src/features/settings/yolo.ts'
import type {UiDriveObservation} from '../src/app/ui-drive.ts'

test('only a prepared-only opener may follow a ready YOLO review; its actual mounted ID and full head must agree',()=>{
  const h=hostStore.getState(),v=useView.getState(),f=mountedPage()
  const slug='fixture',id='change:fixture:item',head='a'.repeat(40),home='/fixture/yolo'
  const observation=(screen:string):UiDriveObservation=>({screen,routeKey:screen,visible:true,owner:f.content(),focus:'screen',overlay:null,overlayStack:[],selection:screen==='review'?'review:'+id:null,controls:[]})
  let nativeClicks=0,passiveOpens=0,registered=false
  const drawn=(n:Element|null|undefined):n is HTMLElement=>!!n?.isConnected
  try{
    hostStore.setState({home,epoch:1,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...h.snapshot,connection:'connected'},work:{...sampleWork(),yolo:{...SAMPLE_YOLO,projects:[{...SAMPLE_YOLO.projects[0]!,slug}]}}})
    f.mount('yolo');useView.setState({screen:'yolo'})
    const root=f.mark('yolo','region',{'data-yolo-page':''}),card=f.element({yoloCard:slug})
    const button=Object.assign(f.element({yoloFollowKind:'rating',yoloFollowTarget:id,yoloFollowEffect:'navigate',yoloFollowHead:head}),{tagName:'BUTTON',click(){nativeClicks++}})
    button.attrs.set('aria-label','See rating');root.selectors.set('[data-yolo-card]',card);card.selectors.set('[data-yolo-follow-kind]',button)
    function inspect(drive:ReturnType<typeof mountedYoloChoices>) {
      const inspect=drive.start({kind:'open-yolo',project:slug,inspect:true},observation('yolo'),()=>true)!
      const r=inspect(observation('yolo'));assert(typeof r==='object' && 'targets' in r)
      assert.equal(r.targets.length,1);return r.targets[0]!
    }
    const unbound=mountedYoloChoices(f.document,drawn,()=>true),handoff=inspect(unbound)
    assert.equal(handoff.effect,'handoff')
    const pending=unbound.start({kind:'open-yolo',project:slug,follow:handoff.ref},observation('yolo'),()=>true)!(observation('yolo'))
    assert(typeof pending==='object' && 'status' in pending && pending.status==='awaiting-user')
    assert.equal(nativeClicks,0)
    const observed=mountedYoloChoices(f.document,drawn,()=>true,(owner,review,exact,mayAct)=>{
      assert.equal(owner,home);assert.equal(review,id);assert.equal(exact,head);assert(mayAct())
      passiveOpens++;useView.getState().openReviewFor(id);f.mount('review',id);return {mounted:()=>registered?{}:null}
    }),offer=inspect(observed)
    assert.equal(offer.effect,'navigate')
    const follow=observed.start({kind:'open-yolo',project:slug,follow:offer.ref},observation('yolo'),()=>true)!
    const after=observation('review'),stage=f.mark('stage','region',{'data-digest-loaded-review':id,'data-digest-loaded-head':'b'.repeat(40)})
    assert.equal(follow(after),'pending')
    stage.attrs.set('data-digest-loaded-head',head)
    assert.equal(follow(after),'pending','paint alone is not an exact newly registered native reader')
    registered=true
    assert.deepEqual(follow(after),{project:slug,follow:offer.ref,kind:'rating',target:id,status:'opened',screen:'review'})
    assert.equal(passiveOpens,1);assert.equal(nativeClicks,0)
  }finally{hostStore.setState(h,true);useView.setState(v,true)}
})
test('the mounted YOLO window opens the exact prepared review, but refuses a lost seat before navigation', async t => {
  const page=mountedPage(), home='/fixture/yolo/reviews', slug='fixture', epoch=47
  const wasHost=hostStore.getState(), wasView=useView.getState()
  for(const [key,value] of Object.entries({location:{search:''}, MutationObserver:page.Observer})) {
    const saved=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    t.after(()=>{if(saved)Object.defineProperty(globalThis,key,saved);else Reflect.deleteProperty(globalThis,key)})
  }
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const wasSetup=useSetup.getState();useSetup.setState({open:false});t.after(()=>useSetup.setState(wasSetup,true))
  const {exactReadHead}=await import('../src/features/review/review-journey-drive.ts')
  const {registerActiveReviewSession}=await import('../src/features/review/state/live-session.ts')
  const {createSession}=await import('../src/features/review/state/session.ts')
  const {createReviewMemory}=await import('../src/features/review/state/memory.ts')
  const {shownPlaces}=await import('../src/features/review/state/cursor.ts')
  const {readFileSync}=await import('node:fs')
  const sample=JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json',import.meta.url),'utf8')) as import('#shared/review/types.ts').Review
  const id='pr:fixture/example/1', head=sample.change.head
  const scoped={...sample,id,memoryScope:'host:'+home}
  let unregister:(()=>void)|undefined, nativeClicks=0
  hostStore.setState({home,epoch,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...wasHost.snapshot,connection:'connected'},work:{...sampleWork(),yolo:{...SAMPLE_YOLO,projects:[{...SAMPLE_YOLO.projects[0]!,slug}]}}})
  useView.setState({screen:'yolo',openReview:null,veil:null,spotlight:false,trail:[]})
  page.mount('yolo')
  const card=page.element({yoloCard:slug}), root=page.mark('yolo','region',{'data-yolo-page':''})
  const button=Object.assign(page.element({yoloFollowKind:'review',yoloFollowTarget:id,yoloFollowEffect:'navigate',yoloFollowHead:head}),{tagName:'BUTTON',click(){nativeClicks++}})
  root.selectors.set('[data-yolo-card]',card);card.selectors.set('[data-yolo-follow-kind]',button)
  const render=useView.subscribe(v=>{
    if(v.screen!=='review'||v.openReview!==id)return
    page.mount('review',id)
    page.mark('reader','region',{'data-digest-loaded-review':id,'data-digest-loaded-head':head})
    unregister=registerActiveReviewSession({reviewId:id,session:createSession(scoped,createReviewMemory()),place:'fixture',shown:shownPlaces(null),workspaceEpoch:epoch,workspaceReady:()=>true})
  })
  const drive=createMountedUiDrive(page.document)
  try {
    const inspect=async()=>{
      const r=await drive.run({kind:'open-yolo',project:slug,inspect:true})
      assert.ok(r.ok,JSON.stringify(r))
      const y=r.view.yolo;assert.ok(y && 'targets' in y)
      assert.equal(y.targets.length,1);assert.equal(y.targets[0]!.effect,'navigate','the mounted window must use the prepared-only reader')
      return {kind:'open-yolo' as const,project:slug,follow:y.targets[0]!.ref}
    }
    const refused=await drive.run(await inspect(),undefined,()=>false)
    assert.equal(refused.ok,false,'a lost seat cannot open the review');assert.equal(useView.getState().screen,'yolo')
    const opened=await drive.run(await inspect())
    assert.ok(opened.ok,JSON.stringify(opened));assert.ok(opened.view.yolo && 'status' in opened.view.yolo)
    assert.equal(opened.view.yolo.status,'opened');assert.equal(opened.view.yolo.target,id);assert.equal(exactReadHead(home,id),head)
    assert.equal(nativeClicks,0,'never use the ordinary button that can start preparation')
  } finally {
    drive.dispose();render();unregister?.();useView.setState(wasView,true);hostStore.setState(wasHost,true)
  }
})
