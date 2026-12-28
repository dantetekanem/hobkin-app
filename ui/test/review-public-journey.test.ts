import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {promisify} from 'node:util'

if(process.env.HOBKIN_REVIEW_JOURNEY!=='1'){
  test('public review commands reach authenticated prepared reader', {timeout:120000}, async()=>{
    const temp=realpathSync(mkdtempSync(join(tmpdir(),'review-public-journey-')))
    try{const result=await promisify(execFile)(process.execPath,['test',fileURLToPath(import.meta.url)],{timeout:115000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:join(temp,'home'),HOBKIN_REVIEW_JOURNEY:'1',PATH:process.env.PATH??''}});assert.match(result.stdout+result.stderr,/1 pass/)}finally{rmSync(temp,{recursive:true,force:true})}
  })
}else test('same title, exact head, read-only opening through mounted loader', {timeout:110000},async t=>{
  const home=process.env.HOBKIN_HOME!,temp=process.env.HOME!
  assert.equal(home,join(temp,'home'));assert.ok(temp.includes('review-public-journey-'))
  const {hostFor}=await import('../../host/test/support.ts'),{DEV_UI_ORIGIN}=await import('../../host/src/access.ts'),{reviewStore}=await import('../../host/src/review/store.ts')
  const {createStore}=await import('zustand/vanilla'),{HostConnection}=await import('../src/lib/host/connection.ts'),{applyHostMessage,applyLink,initialHostState,isLive}=await import('../src/lib/host/state.ts')
  const {createElement,useEffect,useMemo}=await import('react'),{mountView}=await import('./view-draws.ts')
  const sample=JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json',import.meta.url),'utf8')) as import('#shared/review/types.ts').Review
  const files=JSON.parse(readFileSync(new URL('../src/features/review/sample/files.json',import.meta.url),'utf8'))
  const variants=[{id:'pr:fixture/first/1',project:'fixture/first',item:'#1',head:sample.change.head},{id:'pr:fixture/second/2',project:'fixture/second',item:'#2',head:'b'.repeat(40)},...Array.from({length:8},(_,i)=>({id:`pr:fixture/extra/${i+3}`,project:'fixture/extra',item:`#${i+3}`,head:(i+3).toString(16).repeat(40)}))]
  const proofRunId='20260101-121212-model-abcd'
  mkdirSync(join(home,'proofs',proofRunId),{recursive:true})
  writeFileSync(join(home,'proofs',proofRunId,'result.json'),JSON.stringify({id:proofRunId,spec:'One.tla',project:variants[0]!.project,item:variants[0]!.item,head:variants[0]!.head,workers:1,tool:'fixture',outcome:'holds',started:'2026-01-01T00:00:00Z',steps:[],stats:{generated:2,distinct:2,queue:0,depth:1},rules:[],actions:[],definitions:[],samples:[],log:[]}))
  const storeReviews=reviewStore(home)
  for(const entry of variants)storeReviews.write({kind:'pull',owner:'fixture',repo:entry.project.split('/')[1]!,number:Number(entry.item.slice(1))},{...sample,id:entry.id,models:entry===variants[0]?[{spec:'One.tla',run:proofRunId,result:'holds',states:2,unfired:[]}]:sample.models,change:{...sample.change,title:'Same label',project:entry.project,item:entry.item,head:entry.head}},files)
  let providerCalls=0
  const host=await hostFor(t,{root:home,keychain:false,scripted:{reply:()=>{providerCalls++;throw Error('Unexpected model')}}})
  const store=createStore(()=>initialHostState),calls:string[]=[]
  let replaceBeforeGet=false
  let drive:ReturnType<typeof import('../src/app/ui-drive.ts').createUiDrive>|undefined
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as import('../src/lib/host/connection.ts').SocketLike,onMessage:message=>store.setState(s=>applyHostMessage(s,message),true),onLink:link=>store.setState(s=>applyLink(s,link),true),createUiDrive:()=>drive!})
  Object.assign(globalThis,{location:{search:''},__hobkinHost:{store,connection,holds:0},requestAnimationFrame:(f:()=>void)=>setTimeout(f,0),cancelAnimationFrame:clearTimeout})
  const {useView}=await import('../src/app/view-store.ts'),{createUiDrive}=await import('../src/app/ui-drive.ts'),{mountedShell}=await import('../src/app/shell-window.ts'),{mountedFiles}=await import('../src/app/file-window.ts'),{useViewer}=await import('../src/features/viewer/store.ts'),{useWorkTab}=await import('../src/features/work/tab.ts'),{useReviewOrder}=await import('../src/features/work/review-order.ts')
  const {dispatchReviewJourney,mountReviewQueue,exactReadHead,journeyRows}=await import('../src/features/review/review-journey-drive.ts'),{useReviewList}=await import('../src/features/work/use-review-list.ts')
  const {registerActiveReviewSession}=await import('../src/features/review/state/live-session.ts'),{createReviewLoader}=await import('../src/features/review/loader.ts'),{ReviewLoad}=await import('../src/features/review/ReviewLoad.ts'),{reviewMemory}=await import('../src/features/review/state/context.tsx'),{createSession}=await import('../src/features/review/state/session.ts'),{memoryKey}=await import('../src/features/review/state/memory.ts'),{placeOf}=await import('../src/features/review/state/place.ts'),{leaveReview}=await import('../src/features/review/state/leave.ts'),{shownPlaces}=await import('../src/features/review/state/cursor.ts'),{runCommand}=await import('../src/lib/host/client.ts')
  const {dispatchReviewWorkspace}=await import('../src/features/review/review-workspace-drive.ts');
  const {openReviewDetail}=await import('../src/features/review/review-detail-drive.ts');
  const {mountedReviewWorkspace}=await import('../src/features/review/state/live-session.ts');
  const {bindEvidencePanel,readEvidencePart}=await import('../src/features/review/panel/evidence-drive.ts');const {whatMatters}=await import('../src/features/review/panel/sidebar.ts');const {unavailableCi}=await import('#shared/review/ci.ts');
  const {waitingRows,offersStory,sortStory}=await import('../src/features/work/review-story.ts');
  const {rowsOf}=await import('../src/features/work/ai-reviews.ts'),{orderRows}=await import('../src/features/work/review-list.ts'),{placeLookup,projectEntries,entriesOf,projectLookup,oneRowPerLayer,stackLookupOf}=await import('../src/features/work/review-stacks.ts')
  const memory=reviewMemory,shown=shownPlaces(null),docPath=join(temp,'evidence-doc.md')
  writeFileSync(docPath,'# Evidence note\n')
  useView.setState({screen:'home',trail:[],veil:null,spotlight:false});useWorkTab.getState().choose('work')
  function Stage({review}:{review:import('#shared/review/types.ts').Review}){
    const placeKey=useMemo(()=>memoryKey(review),[review])
    const session=useMemo(()=>createSession(review,memory,placeOf(placeKey)),[review,placeKey]);useEffect(()=>{const stop=session.connect();return ()=>{leaveReview({session,memory:{flush:()=>{}},key:placeKey,closed:false,camera:null});stop()}},[session,placeKey]);useEffect(()=>registerActiveReviewSession({reviewId:review.id,session,place:'fixture',shown,workspaceEpoch:store.getState().epoch,workspaceReady:()=>true,workspaceRoot:()=>document.querySelector('[data-reader]')}),[review,session]);useEffect(()=>bindEvidencePanel(session,{open:true,toggle:()=>{},read:part=>{const state=session.getState();return readEvidencePart(part,{session,open:true,review,matters:whatMatters(review,null,state.view.story,state.view.nodes),preparation:null,assessment:null,status:undefined,models:[],seen:state.seen,ci:unavailableCi(review.change.head),merge:null,panel:null})}}),[review,session]);useEffect(()=>{const codeBox=document.querySelector('[data-rv-code]') as HTMLElement|null;if(codeBox){Object.defineProperty(codeBox,'scrollHeight',{configurable:true,value:600});Object.defineProperty(codeBox,'clientHeight',{configurable:true,value:200});codeBox.scrollTop=0}},[]);return createElement('div',{'data-reader':review.id},review.change.head,createElement('div',{'data-rv-code':'',tabIndex:-1},'code scroll body'),createElement('a',{'data-file':docPath,href:'#'},'evidence-doc.md'))
  }
  function Reader({id}:{id:string}){
    const loader=useMemo(()=>createReviewLoader({id,scope:`host:${home}`,exactHead:exactReadHead(home,id),memory,command:((name:string,args:unknown)=>{calls.push(name);if(name==='review.get'&&replaceBeforeGet){replaceBeforeGet=false;const row=variants[1]!;storeReviews.write({kind:'pull',owner:'fixture',repo:'second',number:2},{...sample,id:row.id,change:{...sample.change,title:'Same label',project:row.project,item:row.item,head:'c'.repeat(40)}},files)}return runCommand(name as never,args as never)}) as import('../src/features/review/loader.ts').ReviewCommands}),[id]);useEffect(()=>{void loader.load();return()=>loader.dispose()},[loader]);return createElement(ReviewLoad,{loader,renderReview:review=>createElement(Stage,{review})})
  }
  function Queue(){
    const reviews=useReviewList(true),order=useReviewOrder(s=>s.order)
    useEffect(()=>{if(!reviews.list)return;const place=placeLookup([],[]),nativeRows=oneRowPerLayer(rowsOf(reviews.list),place),stack=stackLookupOf(place),rows=journeyRows(projectEntries(entriesOf(orderRows(nativeRows,order,stack),place),projectLookup([])),place),waiting=waitingRows(nativeRows);return mountReviewQueue({home,epoch:store.getState().epoch,order,rows,storyIds:offersStory(waiting)?sortStory(waiting,stack).map(r=>r.item.id):[],fresh:!reviews.reading&&!reviews.error})},[reviews.list,reviews.reading,reviews.error,order]);return createElement('div',{'data-queue':''},'Review queue')
  }
  function Window(){const screen=useView(s=>s.screen),id=useView(s=>s.openReview),proof=useView(s=>s.openProof),viewer=useViewer();return createElement('section',null,screen==='review'&&id?createElement(Reader,{id,key:id}):screen==='proof'&&proof?createElement('div',{'data-proof':proof},proof):screen==='reviews'?createElement(Queue):null,viewer.open&&viewer.path?createElement('div',{role:'dialog','data-ui-file-viewer':viewer.path,'data-ui-file-generation':String(viewer.generation)},createElement('span',{'data-ui-file-status':'text'},'loaded')):null)}
  const mounted=await mountView(()=>createElement(Window),true)
  Object.assign(document,{querySelector:(selector:string)=>mounted.container.querySelector(selector),querySelectorAll:(selector:string)=>mounted.container.querySelectorAll(selector)})
  const drawn=(node:Element|null|undefined):node is HTMLElement=>Boolean(node&&(node as HTMLElement).isConnected)
  const shellWindow=mountedShell(document,drawn,()=>true)
  const filesWindow=mountedFiles(document,drawn,()=>true)
  const observe=()=>{const view=useView.getState(),viewer=useViewer.getState(),entry=mountedReviewWorkspace(),r=entry?.session.getState().review,selection=view.screen==='review'&&view.openReview&&mounted.container.querySelector(`[data-reader="${view.openReview}"]`)?`review:${view.openReview}`:view.screen==='proof'&&view.openProof&&mounted.container.querySelector(`[data-proof="${view.openProof}"]`)?`proof:${view.openProof}`:null;const base={screen:view.screen,routeKey:view.screen,owner:mounted.container.firstChild!,visible:true,overlay:viewer.open?'dialog':null,overlayStack:viewer.open?['dialog']:[],controls:[],focus:null,selection,reviewSeat:entry??undefined,reviewIdentity:r?JSON.stringify([r.id,r.change.head,r.change.item,r.snapshot]):undefined} as unknown as import('../src/app/ui-drive.ts').UiDriveObservation;return filesWindow.inspect(shellWindow.inspect(base))}
  drive=createUiDrive({observe,currentScreen:()=>useView.getState().screen,subscribeView:useView.subscribe,shell:shellWindow.shell,files:filesWindow,reviewWorkspace:dispatchReviewWorkspace,reviewDetail:(action,mayAct)=>openReviewDetail(action,mayAct,screen=>observe().screen===screen&&Boolean(mounted.container.querySelector(screen==='review'?'[data-reader]':'[data-queue]'))) ,navigate:()=>{},wait:()=>new Promise<void>(r=>setTimeout(r,16)),reviewJourney:(action,mayAct)=>dispatchReviewJourney(action,mayAct,screen=>observe().screen===screen&&Boolean(mounted.container.querySelector(screen==='review'?'[data-reader]':'[data-queue]')))})
  try{
    connection.start()
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(Error('No live seat'))},10000),stop=store.subscribe(s=>{if(isLive(s)&&s.snapshotReady&&s.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})})
    const entry=fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
    const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>execFile(process.execPath,[entry,...args,'--home',home,'--json'],{cwd:temp,timeout:10000,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
    const ok=async(...args:string[])=>{const r=await run(...args);assert.equal(r.code,0,r.err);return JSON.parse(r.out)}
    const writes:string[]=[]
    const unsubscribe=[useView.subscribe(()=>writes.push('view')),useWorkTab.subscribe(()=>writes.push('tab')),useReviewOrder.subscribe(()=>writes.push('order'))]
    const saved=await ok('reviews','list','--saved');assert.equal(saved.source,'saved-local');assert.equal(saved.currentQueue,false);assert.equal(saved.rows.length,10)
    const list=await ok('reviews','list','--order','oldest')
    assert.deepEqual(writes,[],'not even a transient screen, tab or sort change')
    assert.equal(list.view.reviewJourney.source,'host-queue');assert.equal(list.view.reviewJourney.order,'oldest')
    assert.equal(list.view.reviewJourney.rows.length,10);assert.equal(list.windowId,undefined)
    const filtered=await ok('reviews','list','--project','fixture/first');assert.equal(filtered.view.reviewJourney.project,'fixture/first');assert.equal(filtered.view.reviewJourney.rows.length,1)
    const first=variants[0]!,second=variants[1]!
    const shownRow=await ok('reviews','show',second.id);assert.equal(shownRow.view.reviewJourney.rows[0].id,second.id)
    const missing=await run('reviews','show','pr:fixture/missing/186')
    assert.equal(missing.code,1);assert.match(missing.err,/not found/i)
    assert.equal((await run('reviews','show','not-an-id')).code,1)
    // Old callers must not be able to navigate via the window adapter either.
    for(const action of [{kind:'review-journey',op:'list',order:'priority'},{kind:'review-journey',op:'show',id:second.id}] as const){
      assert.equal((await drive.run(action)).ok,false)
      assert.equal(await dispatchReviewJourney(action,()=>true,()=>{throw Error('read waited for paint')}),undefined)
    }
    unsubscribe.forEach(stop=>stop())
    assert.deepEqual(writes,[])
    assert.equal(useView.getState().screen,'home')
    const opened=await ok('open','review',first.id,'--repo',first.project,'--head',first.head,'--layer',first.item);assert.equal(opened.view.reviewJourney.source,'mounted-reader');assert.match(mounted.container.textContent,new RegExp(first.head))
    const detail=await ok('reviews','view','read','--id',first.id,'--head',first.head,'--layer',first.item);assert.equal(detail.view.reviewWorkspace.action.id,first.id)
    const pin=[first.id,'--repo',first.project,'--head',first.head,'--layer',first.item]
    const evidence=await ok('reviews','show',...pin,'--part','overview');assert.equal(evidence.view.reviewDetail.state.data.change.head,first.head);assert.equal(evidence.view.reviewDetail.state.part,'overview')
    const anchor=sample.nodes.flatMap(node=>node.anchors).find(a=>a.side==='added'&&sample.files.some(f=>f.id===a.fileId&&!f.binary&&f.status!=='unchanged'))!
    const file=sample.files.find(f=>f.id===anchor.fileId)!
    const expected=files.find((f:{fileId:string})=>f.fileId===file.id).head.split(/\r?\n/)[anchor.startLine-1]
    const code=await ok('reviews','code',...pin,'--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.startLine}`)
    assert.equal(code.view.reviewDetail.state.file,file.path);assert.deepEqual(code.view.reviewDetail.state.text,[expected]);assert.equal(code.view.reviewDetail.state.side,'added')
    assert.equal(mountedReviewWorkspace()!.session.getState().selection?.startLine,anchor.startLine)
    const single=await ok('reviews','code',...pin,'--move','single');assert.equal(single.view.reviewDetail.state.split,false)
    const split=await ok('reviews','code',...pin,'--move','split');assert.equal(split.view.reviewDetail.state.split,true)
    const noteRead=await ok('reviews','notes','list',...pin);assert.equal(noteRead.view.reviewDetail.state.target.target.kind,'lines')
    const added=await ok('reviews','notes','add',...pin,'--revision',noteRead.view.reviewDetail.state.revision,'--intent','comment','--text','synthetic local note');const note=added.view.reviewDetail.state.notes.find((n:{text:string})=>n.text==='synthetic local note');assert.equal(note.author,'user');assert.equal(note.sent,undefined);assert.ok(mountedReviewWorkspace()!.session.getState().notes.some(n=>n.id===note.id))
    const staleNote=await run('reviews','notes','add',...pin,'--revision',noteRead.view.reviewDetail.state.revision,'--intent','comment','--text','stale');assert.equal(staleNote.code,1)
    const reader=mountedReviewWorkspace()
    await ok('reviews','show',first.id)
    assert.equal(mountedReviewWorkspace(),reader)
    assert.equal(useView.getState().screen,'review')
    const direct=await ok('open','review',...pin,'--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.startLine}`);assert.equal(direct.view.reviewDetail.state.file,file.path)
    // RV-06: resize code panel (larger/smaller) and scroll [data-rv-code] through public route
    const backGraph=await ok('reviews','code',...pin,'--move','return');assert.equal(backGraph.view.reviewDetail.state.look,'graph')
    await ok('reviews','view','number','2','--id',first.id,'--head',first.head,'--layer',first.item)
    const anchorNode=sample.nodes.find(node=>node.anchors.length>0&&node.title)!
    await ok('reviews','focus','find',anchorNode.title,'--id',first.id,'--head',first.head,'--layer',first.item)
    const focusedCode=await ok('reviews','code',...pin,'--move','focus');assert.equal(focusedCode.view.reviewDetail.state.look,'graph')
    const larger=await ok('reviews','code',...pin,'--move','larger');assert.ok(larger.view.reviewDetail.state.panelShare>0.3)
    const smaller=await ok('reviews','code',...pin,'--move','smaller');assert.equal(smaller.view.reviewDetail.state.panelShare,0.3)
    const readReview=await ok('ui','read')
    const scrollControl=readReview.view.controls.find((c:{role:string;label:string})=>c.role==='region'&&c.label==='Review code')
    assert.ok(scrollControl,'expected Review code scroll region control')
    const scrolled=await ok('ui','scroll',scrollControl.ref,'down');assert.equal(scrolled.view.effect,'scroll')
    assert.ok((mounted.container.querySelector('[data-rv-code]') as unknown as { scrollTop: number }).scrollTop>0)
    // RV-07: follow an offered file link in the review and return via ui back preserving exact review position
    const resumedCode=await ok('open','review',...pin,'--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.startLine}`);assert.equal(resumedCode.view.reviewDetail.state.file,file.path)
    const stepBefore=mountedReviewWorkspace()!.session.getState().story.step
    assert.equal(stepBefore,1)
    const openedLink=await ok('open','file',docPath);assert.equal(openedLink.view.file.path,docPath);assert.equal(openedLink.view.file.status,'text')
    const closedLink=await ok('ui','back');assert.equal(closedLink.view.file.status,'closed');assert.equal(useView.getState().screen,'review');assert.equal(mountedReviewWorkspace()!.session.getState().story.step,stepBefore);assert.equal(mountedReviewWorkspace()!.session.getState().diff.file,file.id)
    // RV-09 + RV-06 return: full proof -> public ui back restores review step, code look and file position
    const openedProof=await ok('open','review',...pin,'--proof',proofRunId);assert.equal(openedProof.view.reviewDetail.state.run,proofRunId)
    const fullProof=await ok('reviews','proof','full',first.id,proofRunId,'--repo',first.project,'--head',first.head,'--layer',first.item);assert.equal(fullProof.view.reviewDetail.state.status,'requested');assert.equal(useView.getState().screen,'proof');assert.equal(useView.getState().openProof,proofRunId)
    const returned=await ok('ui','back');assert.equal(returned.view.screen,'review');assert.equal(useView.getState().screen,'review');assert.equal(useView.getState().openReview,first.id);assert.equal(mountedReviewWorkspace()!.session.getState().story.step,stepBefore);assert.equal(mountedReviewWorkspace()!.session.getState().look,'code');assert.equal(mountedReviewWorkspace()!.session.getState().diff.file,file.id)
    const invalidRange=await run('reviews','code',...pin,'--file',file.path,'--side','added','--lines','999999:999999');assert.equal(invalidRange.code,1)
    const invalidFile=await run('reviews','code',...pin,'--file','foreign/file.ts');assert.equal(invalidFile.code,1)
    await assert.rejects(runCommand('review.file',{id:first.id,fileId:file.id,exactHead:'f'.repeat(40),snapshot:sample.snapshot}));await assert.rejects(runCommand('review.file',{id:first.id,fileId:file.id,exactHead:first.head,snapshot:'f'.repeat(64)}))
    const wrong=await run('open','review',second.id,'--repo',second.project,'--head',first.head,'--layer',second.item);assert.equal(wrong.code,1);assert.doesNotMatch(wrong.out,/mounted-reader/)
    replaceBeforeGet=true
    const raced=await run('open','review',second.id,'--repo',second.project,'--head',second.head,'--layer',second.item);assert.equal(raced.code,1,raced.out);assert.equal(replaceBeforeGet,false,'replacement happened after queue selection and before prepared read');assert.doesNotMatch(raced.out,/mounted-reader/)
    const refreshed=await ok('reviews','show',second.id,'--saved');assert.equal(refreshed.rows[0].head,'c'.repeat(40))
    const easiest=await ok('reviews','list','--order','easiest');const storyRows=easiest.view.reviewJourney.rows;const select=(row:any)=>[row.id,'--repo',row.repo,'--head',row.head,'--layer',row.layer];
    const started=await ok('reviews','story-start',...select(storyRows[0]));assert.equal(started.view.reviewJourney.op,'story-start')
    const advanced=await ok('reviews','story-next',...select(storyRows[1]));assert.equal(advanced.view.reviewJourney.rows[0].id,storyRows[1].id)
    assert.deepEqual(calls.filter(c=>c==='review.prepare'),[]);assert.equal(providerCalls,0)
  }finally{drive.dispose();connection.stop();await mounted.unmount()}
})
