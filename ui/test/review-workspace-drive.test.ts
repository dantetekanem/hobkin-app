import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import type { Review } from '#shared/review/types.ts'
import { largeReview } from '../src/features/review/sample/large.ts'
import { pullReview } from '../src/features/review/sample/pull.ts'
import { bindFinder } from '../src/features/review/graph/finder-drive.ts'
import { findNodes } from '../src/features/review/graph/finder.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createCameraRig } from '../src/features/review/story/rig.ts'
import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { useView } from '../src/app/view-store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { actOnReviewWorkspace, dispatchReviewWorkspace } from '../src/features/review/review-workspace-drive.ts'
import { parseReviewWorkspaceArgs, matchesReviewWorkspace } from '../../packages/hobkin/src/cli/review-workspace-contract.mjs'
const review = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url),'utf8')) as Review
review.id=`change:${review.change.project}:${review.change.item}`
const identity=['--id',review.id,'--head',review.change.head,'--layer',review.change.item]
const command=(family:string,...words:string[])=>parseReviewWorkspaceArgs(family,[...words,...identity])!.action
const open=()=>{ const memory=createReviewMemory(); const session=createSession(review,memory); const stop=session.connect(); return {session,memory,stop,act:(family:string,...words:string[])=>actOnReviewWorkspace(session,command(family,...words),()=>true)} }
test('exact grammar rejects foreign or missing identity, extras, and unrelated effects',()=>{
  assert.throws(()=>parseReviewWorkspaceArgs('seen',['mark','u4','--id',review.id]));
  assert.throws(()=>command('view','approve'));
  assert.throws(()=>command('wire','confirm','x','--layer','wrong'));
  const a=open(); const state=a.session.getState();
  const target=command('focus','node','u4');
  for(const changed of [{...target,head:'other'},{...target,id:'other'},{...target,layer:'other'}]) assert.equal(actOnReviewWorkspace(a.session,changed,()=>true),undefined)
  assert.equal(actOnReviewWorkspace(a.session,target,()=>false),undefined)
  assert.equal(a.session.getState(),state); a.stop()
})
test('walk, view, focus and finder use the native session and preserve history',()=>{
  const a=open(); const state=a.session.getState(); const step=state.view.story[1]!.id
  assert.equal(a.act('view','step',step)?.state.step,step)
  const numbered=a.act('view','number','1')!
  assert.equal(numbered.state.step,state.view.story[0]!.id)
  assert.equal(numbered.state.stepNumber,1)
  assert.equal(a.act('view','number',String(state.view.story.length+1)),undefined,'no substitution for a missing step')
  assert.ok(a.act('focus','node','u4'))
  assert.ok(a.act('graph','whole')?.state.whole)
  assert.ok(a.act('view','back'))
  assert.equal(a.act('focus','find','absolutely nonexistent node'),undefined)
  assert.ok(a.act('graph','outline'))
  assert.equal(a.act('graph','flow','top-to-bottom')?.state.flow,'top-to-bottom')
  assert.equal(a.act('view','mode','roam')?.state.mode,'roam')
  assert.equal(a.act('view','next'),undefined)
  assert.equal(a.act('view','look','code')?.state.look,'code')
  assert.equal(a.act('graph','whole'),undefined); a.stop()
})
test('seen and proposed wire decisions are local memory, including reopen and restore',()=>{
  const a=open(); const node='u4'; const edge=review.edges.find(e=>e.certainty==='model')!
  assert.equal(a.act('view','read')?.state.remainingUnseen,null,'an older review did not rate attention; missing is not zero')
  assert.ok(a.act('seen','mark',node)?.state.seen.includes(node))
  assert.ok(a.act('seen','mark',node)?.state.seen.includes(node),'mark is idempotent')
  assert.ok(a.act('wire','confirm',edge.id)?.state.confirmed.includes(edge.id))
  assert.ok(a.act('wire','remove',edge.id)?.state.removed.includes(edge.id))
  const reopened=createSession(review,a.memory); const disconnect=reopened.connect()
  assert.ok(reopened.getState().seen.has(node)); assert.ok(reopened.getState().view.removed.some(e=>e.id===edge.id));
  assert.ok(!a.act('seen','unmark',node)?.state.seen.includes(node))
  const action=command('wire','restore',edge.id); const receipt=a.act('wire','restore',edge.id)!
  const view={screen:'review',revision:1,visible:true,focus:null,overlay:null,overlayStack:[],selection:review.id,reviewWorkspace:receipt};
  assert.ok(matchesReviewWorkspace(action,view)); assert.ok(!matchesReviewWorkspace({...action,head:'foreign'},view))
  disconnect();a.stop()
})


test('native camera rig pans and zooms; fit requests actual session framing',()=>{
  const a=open(),rig=createCameraRig();
  const act=(fam:string,...words:string[])=>actOnReviewWorkspace(a.session,command(fam,...words),()=>true,undefined,rig)
  const move=rig.viewport.get(); const p=act('graph','pan','120','-37')!
  assert.equal(p.state.viewport?.x,move.x+120); assert.equal(p.state.viewport?.y,move.y-37)
  const z=act('graph','zoom','120')!; assert.ok(Math.abs(z.state.viewport!.zoom-1.2)<.0001)
  const old=a.session.getState().move.key; assert.equal(act('graph','fit')?.state.moveKey,old+1)
  const node=a.session.getState().view.nodes[0]!; assert.deepEqual(act('graph','move-node',node.id,'80','90')?.state.position,{x:80,y:90})
  assert.ok(act('graph','reset-layout')); assert.notDeepEqual(a.session.getState().nodeOf.get(node.id)?.position,{x:80,y:90})
  a.stop()
})

test('dispatcher pins mounted review, host epoch, and readiness; foreign routes and heads never act',t=>{
  const oldHost=hostStore.getState(),oldView=useView.getState()
  const scoped={...review,memoryScope:'host:/fixture/review-workspace'}
  const memory=createReviewMemory(),session=createSession(scoped,memory),stop=session.connect()
  hostStore.setState({home:'/fixture/review-workspace',epoch:42,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
  useView.setState({screen:'review',openReview:review.id})
  let ready=true
  const unregister=registerActiveReviewSession({reviewId:review.id,session,place:'fixture',shown:shownPlaces(null),camera:createCameraRig(),workspaceEpoch:42,workspaceReady:()=>ready})
  t.after(()=>{unregister();stop();hostStore.setState(oldHost,true);useView.setState(oldView,true)})
  const read=command('view','read'),mark=command('seen','mark','u4')
  const initial=dispatchReviewWorkspace(read,()=>true)!
  assert.ok(initial.state.available?.nodes.includes('u4'))
  const view={screen:'review',revision:1,visible:true,focus:null,overlay:null,overlayStack:[],selection:review.id,reviewWorkspace:initial};
  assert.ok(matchesReviewWorkspace(read,view)); assert.ok(!matchesReviewWorkspace(read,{...view,other:true})); assert.ok(!matchesReviewWorkspace(read,{...view,overlay:'dialog'}))
  ready=false; assert.equal(dispatchReviewWorkspace(mark,()=>true),undefined); ready=true
  useView.setState({screen:'work'}); assert.equal(dispatchReviewWorkspace(mark,()=>true),undefined); useView.setState({screen:'review'})
  assert.equal(dispatchReviewWorkspace({...mark,head:'a'.repeat(40)},()=>true),undefined)
  hostStore.setState({epoch:43}); assert.equal(dispatchReviewWorkspace(mark,()=>true),undefined)
  hostStore.setState({epoch:42,home:'/foreign'}); assert.equal(dispatchReviewWorkspace(mark,()=>true),undefined)
  hostStore.setState({home:'/fixture/review-workspace'}); assert.equal(dispatchReviewWorkspace(mark,()=>false),undefined)
  assert.equal(session.getState().seen.has('u4'),false)
  assert.ok(dispatchReviewWorkspace(mark,()=>true)?.state.seen.includes('u4'))
})


test('large review uses native Focus groups, zone navigation and next-unseen rank; marks stay local',()=>{
  const large = {...largeReview().review,id:review.id, change:{...largeReview().review.change,head:review.change.head,item:review.change.item}}
  const memory=createReviewMemory(), session=createSession(large,memory), stop=session.connect()
  const act=(f:string,...args:string[])=>actOnReviewWorkspace(session,command(f,...args),()=>true)
  assert.equal(act('graph','read')?.state.focusedGraph,true)
  const group=Object.values(session.getState().view.plan.groups).find(g=>g.label==='Docs')!
  assert.ok(act('graph','toggle-group',group.id)?.state.openedGroups.includes(group.id))
  assert.ok(act('seen','mark',group.id)?.state.affected.every(id=>session.getState().seen.has(id)))
  assert.ok(act('seen','unmark',group.id)?.state.affected.every(id=>!session.getState().seen.has(id)))
  const needs=large.nodes.filter(n=>n.attention?.tier==='needs-you').sort((l,r)=>l.attention!.rank-r.attention!.rank)
  const first=needs[0]!
  assert.equal(act('view','read')?.state.remainingUnseen,needs.length)
  assert.equal(act('seen','mark',first.id)?.state.remainingUnseen,needs.length-1)
  assert.equal(act('seen','unmark',first.id)?.state.remainingUnseen,needs.length)
  act('graph','whole'); assert.ok(act('focus','next-unseen')?.state.focus.includes(first.id))
  const zone=session.getState().view.zones.find(z=>!z.tests)!
  assert.ok(act('graph','toggle-zone',zone.id)?.state.foldedZones.includes(zone.id))
  assert.ok(act('graph','next-zone'))
  stop()
})

test('PR review identity also pins its native layer item; host-derived wires and foreign node IDs are rejected',()=>{
  const pull={...pullReview('pr:hobkin-sample/storefront/482'), change:{...pullReview('pr:hobkin-sample/storefront/482').change,head:review.change.head}}
  const session=createSession(pull,createReviewMemory()),stop=session.connect()
  const act=(f:string,...args:string[])=>parseReviewWorkspaceArgs(f,[...args,'--id',pull.id,'--head',pull.change.head,'--layer',pull.change.item])!.action
  const mark=act('seen','mark','u4'); const before=session.getState()
  assert.equal(actOnReviewWorkspace(session,{...mark,layer:'#483'},()=>true),undefined)
  const derived=pull.edges.find(e=>e.certainty==='host')!
  assert.equal(actOnReviewWorkspace(session,act('wire','remove',derived.id),()=>true),undefined)
  assert.equal(actOnReviewWorkspace(session,act('focus','node','nonesuch'),()=>true),undefined)
  assert.equal(session.getState(),before)
  const code=actOnReviewWorkspace(session,act('view','look','code'),()=>true)
  assert.equal(code?.state.look,'code')
  const file=pull.files[0]!
  const changed=actOnReviewWorkspace(session,act('seen','toggle-file',file.id),()=>true)
  assert.ok(changed?.state.affected.length)
  stop()
})

test('public parsed panel commands require the exact painted panel and mounted review, returning native focus',async t=>{
  const {mountedPage}=await import('./mounted-page-fixture.ts')
  const page=mountedPage()
  for(const [key,value] of Object.entries({location:{search:''},MutationObserver:page.Observer})){
    const old=Object.getOwnPropertyDescriptor(globalThis,key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    t.after(()=>{if(old)Object.defineProperty(globalThis,key,old);else Reflect.deleteProperty(globalThis,key)})
  }
  const {createMountedUiDrive}=await import('../src/app/ui-drive-window.ts')
  const {parseUiDrive}=await import('hobkin/src/cli/ui-drive.mjs')
  const {isUiDriveView}=await import('#shared/protocol/ui-drive.ts')
  const {useSetup}=await import('../src/features/onboarding/store.ts')
  const {useTour}=await import('../src/features/tour/store.ts')
  const {useVoice}=await import('../src/features/voice/store.ts')
  const oldDocument=Object.getOwnPropertyDescriptor(globalThis,'document')
  Object.defineProperty(globalThis,'document',{configurable:true,value:page.document})
  t.after(()=>{if(oldDocument)Object.defineProperty(globalThis,'document',oldDocument);else Reflect.deleteProperty(globalThis,'document')})
  const oldHost=hostStore.getState(),oldView=useView.getState(),oldSetup=useSetup.getState(),oldTour=useTour.getState(),oldVoice=useVoice.getState()
  t.after(()=>{hostStore.setState(oldHost,true);useView.setState(oldView,true);useSetup.setState(oldSetup);useTour.setState(oldTour);useVoice.setState(oldVoice)})
  hostStore.setState({home:'/fixture/review-panels',epoch:72,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
  useView.setState({screen:'review',openReview:review.id,spotlight:false,veil:null,trail:[]})
  useSetup.setState({open:false});useTour.setState({open:false});useVoice.setState({open:false})
  page.mount('review',review.id)
  const root=page.content().firstElementChild!
  root.attrs.set('data-rv-root','')
  const panels={finder:page.mark('fixture-finder','dialog',{'data-ui-drive-overlay':'finder'}),shortcuts:page.mark('fixture-shortcuts','dialog',{'data-ui-drive-overlay':'shortcuts'})}
  for(const [kind,panel] of Object.entries(panels)){
    panel.parentElement=root;panel.isConnected=false;panel.textContent=`Native ${kind} contents`
    root.selectors.set(`[data-ui-drive-overlay="${kind}"]`,panel)
  }
  const show=(kind:keyof typeof panels,visible:boolean)=>{
    const node=panels[kind];node.isConnected=visible
    if(visible){root.selectors.set(`[data-ui-drive-overlay="${kind}"]`,node);node.focus()}
    else root.selectors.delete(`[data-ui-drive-overlay="${kind}"]`)
    page.changed()
  }
  for(const kind of ['finder','shortcuts'] as const)show(kind,false)
  const scoped={...review,nodes:review.nodes.map((node,index)=>index<2?{...node,title:'Duplicate label'}:node),memoryScope:'host:/fixture/review-panels'}
  const session=createSession(scoped,createReviewMemory()),stop=session.connect()
  let query='',active=0
  const hits=()=>{const state=session.getState();return findNodes([...state.view.nodes,...state.view.hidden],query,8,state.view.flow)}
  let committed=true
  const unbind=bindFinder(session,{
    panel:panels.finder as unknown as HTMLElement,
    current:()=>committed,
    read:()=>({status:'observed',query,active:hits()[active]?.id??null,rows:hits().map(hit=>{const node=session.getState().nodeOf.get(hit.id)!;return {id:hit.id,title:node.title,subtitle:node.subtitle??null}})}),
    filter:value=>{query=value;active=0},
    highlight:id=>{const index=hits().findIndex(hit=>hit.id===id);if(index<0)return false;active=index;return true},
    select:id=>{if(!hits().some(hit=>hit.id===id))return false;session.getState().closeFinder();session.getState().reach(id);root.focus();return true},
  })
  const unsub=session.subscribe((after,before)=>{if(after.finder!==before.finder){query='';active=0;show('finder',after.finder)}})
  let ready=true,shortcutPrevious:ReturnType<typeof page.activeElement>|undefined
  const unregister=registerActiveReviewSession({reviewId:review.id,session,place:'panel-fixture',shown:shownPlaces(null),workspaceEpoch:72,workspaceReady:()=>ready,workspaceRoot:()=>root as unknown as HTMLElement,
    setShortcuts:visible=>{if(visible)shortcutPrevious=page.activeElement();show('shortcuts',visible);if(!visible)shortcutPrevious?.focus()},
    shortcutPrior:()=>shortcutPrevious as unknown as HTMLElement??null,shortcutFocusRestored:()=>page.activeElement()===shortcutPrevious})
  const drive=createMountedUiDrive(page.document)
  t.after(()=>{drive.dispose();unregister();unsub();unbind();stop()})
  const run=(family:string,...words:string[])=>{const request=parseUiDrive('reviews',[family,...words,...identity]);assert.ok('action' in request);return drive.run(request.action)}
  const opened=await run('finder','open');assert.ok(opened.ok,JSON.stringify(opened));assert.ok(isUiDriveView(opened.view));assert.equal(opened.view.reviewWorkspace?.state.panel,'Native finder contents')
  assert.deepEqual(opened.view.overlayStack,['finder']);assert.equal((await run('finder','read')).ok,true)
  assert.equal((await run('shortcuts','read')).ok,false)
  assert.equal((await run('view','read')).ok,false)
  const generic=await drive.run({kind:'state'});assert.ok(generic.ok);assert.ok(!generic.view.reviewWorkspace);assert.ok(!JSON.stringify(generic).includes('Native finder contents'))
  assert.equal((await drive.run({...command('finder','close'),layer:'wrong'})).ok,false)
  panels.finder.parentElement=page.content();page.changed();assert.equal((await run('finder','close')).ok,false)
  panels.finder.parentElement=root;page.changed()
  assert.equal((await run('finder','select','a')).ok,false)
  assert.equal((await drive.run({...command('finder','close'),head:'a'.repeat(40)})).ok,false)
  const prior=session.getState().focus.slice()
  ready=false;assert.equal((await run('finder','close')).ok,false);ready=true
  page.dialog(true);assert.equal((await run('finder','close')).ok,false);page.dialog(false)
  assert.equal((await run('finder','close')).ok,true);assert.deepEqual(session.getState().focus,prior);assert.equal(page.activeElement(),root)
  assert.equal((await run('finder','open')).ok,true)
  const filtered=await run('finder','filter','Duplicate label');assert.ok(filtered.ok,JSON.stringify(filtered));assert.deepEqual(filtered.view.reviewWorkspace?.state.finderDetails,{status:'requested'})
  const read=await run('finder','read');assert.ok(read.ok);const details=read.view.reviewWorkspace?.state.finderDetails;assert.ok(details?.status==='observed');assert.equal(details.query,'Duplicate label');assert.equal(details.rows.filter(row=>row.title==='Duplicate label').length,2)
  const duplicate=details.rows.filter(row=>row.title==='Duplicate label')[1]!.id
  assert.equal((await run('finder','select','Duplicate label')).ok,false)
  assert.equal((await run('finder','select-id','nonexistent')).ok,false)
  assert.equal((await run('finder','highlight',duplicate)).ok,true)
  const highlighted=await run('finder','read');assert.ok(highlighted.ok);assert.equal(highlighted.view.reviewWorkspace?.state.finderDetails?.status,'observed');assert.equal(highlighted.view.reviewWorkspace?.state.finderDetails?.status==='observed'&&highlighted.view.reviewWorkspace.state.finderDetails.active,duplicate)
  committed=false;assert.equal((await run('finder','filter','')).ok,false);assert.equal((await run('finder','select-id',duplicate)).ok,false);committed=true
  ready=false;assert.equal((await run('finder','filter','')).ok,false);ready=true
  assert.equal((await run('finder','filter','')).ok,true)
  const cleared=await run('finder','read');assert.ok(cleared.ok);assert.equal(cleared.view.reviewWorkspace?.state.finderDetails?.status==='observed'&&cleared.view.reviewWorkspace.state.finderDetails.query,'')
  assert.equal((await run('finder','filter','Duplicate label')).ok,true)
  const exact=await run('finder','select-id',duplicate);assert.ok(exact.ok,JSON.stringify(exact));assert.ok(!session.getState().finder)
  assert.equal((await run('finder','open')).ok,true)
  const selected=await run('finder','select','u4');assert.ok(selected.ok,JSON.stringify(selected));assert.equal(session.getState().pointed,'u4');assert.equal(page.activeElement(),root)
  const priorControl=page.element();priorControl.parentElement=root;priorControl.focus()
  session.getState().startNote('comment')
  const draft=session.getState().editor
  assert.ok(draft);assert.equal((await run('shortcuts','open')).ok,false);assert.equal(session.getState().editor,draft);assert.equal(page.activeElement(),priorControl)
  session.getState().closeEditor()
  const alias=parseUiDrive('open',['shortcuts','--scope','review',...identity]);assert.ok('action' in alias)
  const help=await drive.run(alias.action);assert.ok(help.ok,JSON.stringify(help));assert.equal(help.view.reviewWorkspace?.state.shortcutFocus,'sheet')
  assert.equal(help.view.reviewWorkspace?.state.panel,'Native shortcuts contents')
  assert.equal((await run('shortcuts','read')).ok,true)
  assert.equal((await run('finder','open')).ok,false)
  assert.equal((await drive.run({...command('shortcuts','close'),head:'a'.repeat(40)})).ok,false)
  assert.equal((await run('shortcuts','open')).ok,false)
  ready=false;assert.equal((await run('shortcuts','close')).ok,false);ready=true
  page.dialog(true);assert.equal((await run('shortcuts','close')).ok,false);page.dialog(false)
  assert.equal(page.activeElement(),panels.shortcuts)
  const closed=await run('shortcuts','close');assert.ok(closed.ok);assert.equal(closed.view.reviewWorkspace?.state.shortcutFocus,'restored');assert.equal(page.activeElement(),priorControl)
  assert.equal((await run('shortcuts','read')).ok,false)
})
