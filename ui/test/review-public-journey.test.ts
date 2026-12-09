import assert from 'node:assert/strict'
import {execFile} from 'node:child_process'
import {mkdtempSync,readFileSync,realpathSync,rmSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import {fileURLToPath} from 'node:url'
import {test} from 'node:test'
import {promisify} from 'node:util'

if(process.env.HOBKIN_REVIEW_JOURNEY!=='1'){
  test('public review commands reach authenticated prepared reader', {timeout:45000}, async()=>{
    const temp=realpathSync(mkdtempSync(join(tmpdir(),'review-public-journey-')))
    try{const result=await promisify(execFile)(process.execPath,['test',fileURLToPath(import.meta.url)],{timeout:40000,env:{HOME:temp,XDG_CONFIG_HOME:temp,HOBKIN_HOME:join(temp,'home'),HOBKIN_REVIEW_JOURNEY:'1',PATH:process.env.PATH??''}});assert.match(result.stdout+result.stderr,/1 pass/)}finally{rmSync(temp,{recursive:true,force:true})}
  })
}else test('same title, exact head, read-only opening through mounted loader', {timeout:35000},async t=>{
  const home=process.env.HOBKIN_HOME!,temp=process.env.HOME!
  assert.equal(home,join(temp,'home'));assert.ok(temp.includes('review-public-journey-'))
  const {hostFor}=await import('../../host/test/support.ts'),{DEV_UI_ORIGIN}=await import('../../host/src/access.ts'),{reviewStore}=await import('../../host/src/review/store.ts')
  const {createStore}=await import('zustand/vanilla'),{HostConnection}=await import('../src/lib/host/connection.ts'),{applyHostMessage,applyLink,initialHostState,isLive}=await import('../src/lib/host/state.ts')
  const {createElement,useEffect,useMemo}=await import('react'),{mountView}=await import('./view-draws.ts')
  const sample=JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json',import.meta.url),'utf8')) as import('#shared/review/types.ts').Review
  const files=JSON.parse(readFileSync(new URL('../src/features/review/sample/files.json',import.meta.url),'utf8'))
  const variants=[{id:'pr:fixture/first/1',project:'fixture/first',item:'#1',head:sample.change.head},{id:'pr:fixture/second/2',project:'fixture/second',item:'#2',head:'b'.repeat(40)},...Array.from({length:8},(_,i)=>({id:`pr:fixture/extra/${i+3}`,project:'fixture/extra',item:`#${i+3}`,head:(i+3).toString(16).repeat(40)}))]
  const storeReviews=reviewStore(home)
  for(const entry of variants)storeReviews.write({kind:'pull',owner:'fixture',repo:entry.project.split('/')[1]!,number:Number(entry.item.slice(1))},{...sample,id:entry.id,change:{...sample.change,title:'Same label',project:entry.project,item:entry.item,head:entry.head}},files)
  let providerCalls=0
  const host=await hostFor(t,{root:home,keychain:false,scripted:{reply:()=>{providerCalls++;throw Error('Unexpected model')}}})
  const store=createStore(()=>initialHostState),calls:string[]=[]
  let replaceBeforeGet=false
  let drive:ReturnType<typeof import('../src/app/ui-drive.ts').createUiDrive>|undefined
  const connection=new HostConnection({discover:async()=>({url:host.url,token:host.token}),createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as import('../src/lib/host/connection.ts').SocketLike,onMessage:message=>store.setState(s=>applyHostMessage(s,message),true),onLink:link=>store.setState(s=>applyLink(s,link),true),createUiDrive:()=>drive!})
  Object.assign(globalThis,{location:{search:''},__hobkinHost:{store,connection,holds:0},requestAnimationFrame:(f:()=>void)=>setTimeout(f,0),cancelAnimationFrame:clearTimeout})
  const {useView}=await import('../src/app/view-store.ts'),{createUiDrive}=await import('../src/app/ui-drive.ts'),{useWorkTab}=await import('../src/features/work/tab.ts'),{useReviewOrder}=await import('../src/features/work/review-order.ts')
  const {dispatchReviewJourney,mountReviewQueue,exactReadHead,journeyRows}=await import('../src/features/review/review-journey-drive.ts'),{useReviewList}=await import('../src/features/work/use-review-list.ts')
  const {registerActiveReviewSession}=await import('../src/features/review/state/live-session.ts'),{createReviewLoader}=await import('../src/features/review/loader.ts'),{ReviewLoad}=await import('../src/features/review/ReviewLoad.ts'),{reviewMemory}=await import('../src/features/review/state/context.tsx'),{createSession}=await import('../src/features/review/state/session.ts'),{shownPlaces}=await import('../src/features/review/state/cursor.ts'),{runCommand}=await import('../src/lib/host/client.ts')
  const {dispatchReviewWorkspace}=await import('../src/features/review/review-workspace-drive.ts');
  const {openReviewDetail}=await import('../src/features/review/review-detail-drive.ts');
  const {mountedReviewWorkspace}=await import('../src/features/review/state/live-session.ts');
  const {bindEvidencePanel,readEvidencePart}=await import('../src/features/review/panel/evidence-drive.ts');const {whatMatters}=await import('../src/features/review/panel/sidebar.ts');const {unavailableCi}=await import('#shared/review/ci.ts');
  const {waitingRows,offersStory,sortStory}=await import('../src/features/work/review-story.ts');
  const {rowsOf}=await import('../src/features/work/ai-reviews.ts'),{orderRows}=await import('../src/features/work/review-list.ts'),{placeLookup,projectEntries,entriesOf,projectLookup,oneRowPerLayer,stackLookupOf}=await import('../src/features/work/review-stacks.ts')
  const memory=reviewMemory,shown=shownPlaces(null)
  useView.setState({screen:'work',trail:[],veil:null,spotlight:false});useWorkTab.getState().choose('reviews')
  function Stage({review}:{review:import('#shared/review/types.ts').Review}){
    const session=useMemo(()=>createSession(review,memory),[review]);useEffect(()=>session.connect(),[session]);useEffect(()=>registerActiveReviewSession({reviewId:review.id,session,place:'fixture',shown,workspaceEpoch:store.getState().epoch,workspaceReady:()=>true,workspaceRoot:()=>document.querySelector('[data-reader]')}),[review,session]);useEffect(()=>bindEvidencePanel(session,{open:true,toggle:()=>{},read:part=>{const state=session.getState();return readEvidencePart(part,{session,open:true,review,matters:whatMatters(review,null,state.view.story,state.view.nodes),preparation:null,assessment:null,status:undefined,models:[],seen:state.seen,ci:unavailableCi(review.change.head),merge:null,panel:null})}}),[review,session]);return createElement('div',{'data-reader':review.id},review.change.head)
  }
  function Reader({id}:{id:string}){
    const loader=useMemo(()=>createReviewLoader({id,scope:`host:${home}`,exactHead:exactReadHead(home,id),memory,command:((name:string,args:unknown)=>{calls.push(name);if(name==='review.get'&&replaceBeforeGet){replaceBeforeGet=false;const row=variants[1]!;storeReviews.write({kind:'pull',owner:'fixture',repo:'second',number:2},{...sample,id:row.id,change:{...sample.change,title:'Same label',project:row.project,item:row.item,head:'c'.repeat(40)}},files)}return runCommand(name as never,args as never)}) as import('../src/features/review/loader.ts').ReviewCommands}),[id]);useEffect(()=>{void loader.load();return()=>loader.dispose()},[loader]);return createElement(ReviewLoad,{loader,renderReview:review=>createElement(Stage,{review})})
  }
  function Queue(){
    const reviews=useReviewList(true),order=useReviewOrder(s=>s.order)
    useEffect(()=>{if(!reviews.list)return;const place=placeLookup([],[]),nativeRows=oneRowPerLayer(rowsOf(reviews.list),place),stack=stackLookupOf(place),rows=journeyRows(projectEntries(entriesOf(orderRows(nativeRows,order,stack),place),projectLookup([])),place),waiting=waitingRows(nativeRows);return mountReviewQueue({home,epoch:store.getState().epoch,order,rows,storyIds:offersStory(waiting)?sortStory(waiting,stack).map(r=>r.item.id):[],fresh:!reviews.reading&&!reviews.error})},[reviews.list,reviews.reading,reviews.error,order]);return createElement('div',{'data-queue':''},'Review queue')
  }
  function Window(){const screen=useView(s=>s.screen),id=useView(s=>s.openReview);return createElement('section',null,screen==='review'&&id?createElement(Reader,{id,key:id}):createElement(Queue))}
  const mounted=await mountView(()=>createElement(Window),true)
  Object.assign(document,{querySelector:(selector:string)=>mounted.container.querySelector(selector),querySelectorAll:()=>[]})
  const observe=()=>{const entry=mountedReviewWorkspace(),r=entry?.session.getState().review;return {screen:useView.getState().screen,routeKey:useView.getState().screen,owner:mounted.container.firstChild!,visible:true,overlay:null,overlayStack:[],controls:[],focus:null,selection:null,reviewSeat:entry??undefined,reviewIdentity:r?JSON.stringify([r.id,r.change.head,r.change.item,r.snapshot]):undefined} as unknown as import('../src/app/ui-drive.ts').UiDriveObservation}
  drive=createUiDrive({observe,currentScreen:()=>useView.getState().screen,subscribeView:useView.subscribe,reviewWorkspace:dispatchReviewWorkspace,reviewDetail:(action,mayAct)=>openReviewDetail(action,mayAct,screen=>observe().screen===screen&&Boolean(mounted.container.querySelector(screen==='review'?'[data-reader]':'[data-queue]'))) ,navigate:()=>{},wait:()=>new Promise<void>(r=>setTimeout(r,16)),reviewJourney:(action,mayAct)=>dispatchReviewJourney(action,mayAct,screen=>observe().screen===screen&&Boolean(mounted.container.querySelector(screen==='review'?'[data-reader]':'[data-queue]')))})
  try{
    connection.start()
    await new Promise<void>((resolve,reject)=>{const timer=setTimeout(()=>{stop();reject(Error('No live seat'))},10000),stop=store.subscribe(s=>{if(isLive(s)&&s.snapshotReady&&s.snapshot.connection==='connected'){clearTimeout(timer);stop();resolve()}})})
    const entry=fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
    const run=(...args:string[])=>new Promise<{code:number,out:string,err:string}>(resolve=>execFile(process.execPath,[entry,...args,'--home',home,'--json'],{cwd:temp,timeout:10000,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH??''}},(error,out,err)=>resolve({code:error?1:0,out,err})))
    const ok=async(...args:string[])=>{const r=await run(...args);assert.equal(r.code,0,r.err);return JSON.parse(r.out)}
    const saved=await ok('reviews','list','--saved');assert.equal(saved.source,'saved-local');assert.equal(saved.rows.length,10)
    const list=await ok('reviews','list','--order','oldest');assert.equal(list.view.reviewJourney.source,'mounted-queue');assert.equal(list.view.reviewJourney.rows.length,10)
    const filtered=await ok('reviews','list','--project','fixture/first');assert.equal(filtered.view.reviewJourney.project,'fixture/first');assert.equal(filtered.view.reviewJourney.rows.length,1)
    const first=variants[0]!,second=variants[1]!
    const shownRow=await ok('reviews','show',second.id);assert.equal(shownRow.view.reviewJourney.rows[0].id,second.id)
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
    await ok('reviews','show',first.id)
    const direct=await ok('open','review',...pin,'--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.startLine}`);assert.equal(direct.view.reviewDetail.state.file,file.path)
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
