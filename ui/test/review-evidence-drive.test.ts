import assert from 'node:assert/strict'
import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import type { Review } from '#shared/review/types.ts'
import type { ProofRun } from '#shared/protocol/proofs.ts'
import { createReviewMemory } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { bindEvidencePanel, dispatchReviewEvidence, driveLinkedProof, focusProofRepeat, linkedProof, readEvidencePart } from '../src/features/review/panel/evidence-drive.ts'
import { useView } from '../src/app/view-store.ts'
import { openRunAmong } from '../src/features/proofs/open-run.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { unavailableCi } from '#shared/review/ci.ts'
import { whatMatters } from '../src/features/review/panel/sidebar.ts'
import { parseEvidenceArgs } from '../../packages/hobkin/src/cli/review-evidence-contract.mjs'
import { keptOf } from '../src/features/proofs/kept.ts'
const sample=JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
const id='change:fox:work', head='a'.repeat(40), run='20260101-121212-model-abcd', another='20260101-121212-other-abcd', next='20260101-121213-model-abcd'
const model=(spec:string)=>({spec,run,result:'holds' as const,states:2,unfired:[]})
const review:Review={...sample,id,change:{...sample.change,project:'fox',item:'work',head},models:[model('One.tla'),{...model('Two.tla'),run:another}]}
const proof=(id:string,spec:string,more:Partial<ProofRun>={}):ProofRun=>({id,spec,project:'fox',item:'work',head,workers:1,tool:'fixture',outcome:'holds',started:'2026-01-01T00:00:00Z',steps:[],stats:{generated:2,distinct:2,queue:0,depth:1},rules:[],actions:[],definitions:[],samples:[],log:[],...more})
const first=proof(run,'One.tla'), second=proof(another,'Two.tla'), repeated=proof(next,'One.tla')
const base=['--repo','fox','--head',head,'--layer','work']
const action=(op:string,runId=run)=>{const result=parseEvidenceArgs(op==='open'?'open':'reviews',op==='open'?['review',id,'--proof',runId,...base]:['proof',op,id,runId,...base])!.action;if(!('run' in result))throw Error();return result}
function fixture(){const session=createSession(review,createReviewMemory());const calls:string[]=[];const access={read:async(id:string)=>{calls.push(`read:${id}`);return [first,second,repeated].find(run=>run.id===id)!},focusRepeat:(id:string,current:()=>boolean)=>{calls.push(`focus:${id}`);return current()},runs:()=>[first,second],full:(id:string)=>{calls.push(`full:${id}`)}};return {session,access,calls}}
test('exact review head, item and model linkage are required',()=>{
 assert.equal(linkedProof(review,first),true)
 for(const wrong of [{head:'b'.repeat(40)},{project:'other'},{item:'other'}])assert.equal(linkedProof(review,{...first,...wrong}),false)
 assert.equal(linkedProof({...review,id:'pr:fox/r/1'},{...first,id:next}),false)
})
test('inspection and full proof preserve the review place; repeat only focuses the exact selected native control',async()=>{
 const {session,access,calls}=fixture();session.getState().step(1);const before=session.getState();const drive=(op:string,id?:string)=>driveLinkedProof(session,action(op,id),()=>true,access)
 assert.equal(await drive('repeat'),undefined);assert.equal(calls.length,0)
 assert.deepEqual(await drive('open'),{run,part:'run',failure:null,status:'recorded'})
 assert.equal(await drive('repeat',another),undefined)
 assert.deepEqual(await drive('full'),{run,part:'run',failure:null,status:'requested'});assert.equal(calls.at(-1),`full:${run}`)
 assert.equal(session.getState().story,before.story);assert.equal(session.getState().history,before.history);assert.deepEqual(session.getState().focus,before.focus)
 assert.deepEqual(await drive('repeat'),{run,part:'run',failure:null,status:'human-handoff',command:`hobkin proof again ${run}`});assert.equal(session.getState().proof?.run,run);assert.equal(calls.filter(call=>call.startsWith('focus:')).length,1)
 assert.deepEqual(await drive('repeat'),{run,part:'run',failure:null,status:'human-handoff',command:`hobkin proof again ${run}`});assert.equal(session.getState().proof?.run,run);assert.equal(calls.filter(call=>call.startsWith('focus:')).length,2)
})
test('wrong head and checking run never invoke a repeat or change the selection',async()=>{
 const {session,access,calls}=fixture();session.getState().openProof(run)
 const stale={...access,read:async()=>({...first,head:'f'.repeat(40)})}
 assert.equal(await driveLinkedProof(session,action('repeat'),()=>true,stale),undefined)
 for(const wrong of [{...first,id:another},{...first,project:'other'},{...first,item:'other'}])assert.equal(await driveLinkedProof(session,action('repeat'),()=>true,{...access,read:async()=>wrong}),undefined)
 const live={...access,read:async()=>({...first,outcome:'checking' as const})}
 assert.equal(await driveLinkedProof(session,action('repeat'),()=>true,live),undefined)
 assert.equal(session.getState().proof?.run,run);assert.deepEqual(calls,[])
 assert.equal(keptOf(run).tab,'run')
})
test('panel reads keep original description, test coverage and unknown CI rather than inventing a pass',()=>{
 const testNode=sample.nodes.find(node=>node.kind==='test')!
 const exact:Review={...review,change:{...review.change,description:'## Native text\n\n[link](https://example.invalid)'},nodes:[{...testNode,status:'not-run',covers:['u1'],supports:undefined}]}
 const session=createSession(exact,createReviewMemory())
 const facts={session,open:true,review:exact,matters:whatMatters(exact,null,session.getState().view.story,session.getState().view.nodes),preparation:null,assessment:null,status:undefined,models:[],seen:new Set<string>(),ci:unavailableCi(head),merge:null,panel:null}
 assert.deepEqual(readEvidencePart('description',facts),{open:false,written:exact.change.description})
 const tests=readEvidencePart('tests',facts) as {id:string;status:string;covers:string[]}[]
 assert.equal(tests[0]?.status,'not-run');assert.deepEqual(tests[0]?.covers,['u1']);assert.equal(tests[0]?.id,testNode.id)
 const evidence=readEvidencePart('evidence',facts) as {lines:{key:string;text:string}[]}
 assert.equal(evidence.lines.find(line=>line.key==='ci')?.text,'Unavailable')
 assert.equal(evidence.lines.find(line=>line.key==='tests')?.text,'1 without a result')
 assert.equal(readEvidencePart('author',facts),null)
})
test('expired paint and changed selection while a proof read is pending cannot focus or admit anything',async()=>{
 const {session,access,calls}=fixture();session.getState().openProof(run)
 let finish!: (value:ProofRun)=>void
 let active=true
 const owner={...access,read:()=>new Promise<ProofRun>(resolve=>{finish=resolve})}
 const pending=driveLinkedProof(session,action('repeat'),()=>active,owner)
 active=false;finish(first);assert.equal(await pending,undefined)
 active=true
 const changed=driveLinkedProof(session,action('repeat'),()=>active,owner)
 session.getState().openProof(another);finish(first);assert.equal(await changed,undefined)
 assert.equal(session.getState().proof?.run,another);assert.deepEqual(calls,[])
 session.getState().openProof(run)
 const replaced=driveLinkedProof(session,action('repeat'),()=>active,owner)
 session.getState().adopt({...review,change:{...review.change,head:'b'.repeat(40)}});finish(first)
 assert.equal(await replaced,undefined);assert.deepEqual(calls,[])
})
test('native handoff checks exact visible enabled button and actual focus without a click',()=>{
 let focused: unknown = null, clicks=0, visible=true, disabled=false, valid=true
 const button={dataset:{proofRepeat:run},isConnected:true,getClientRects:()=>({length:Number(visible)}),matches:()=>disabled,focus:()=>{focused=button},click:()=>{clicks++}}
 const wrong={...button,dataset:{proofRepeat:another}}
 let buttons=[wrong,button]
 const root={isConnected:true,querySelectorAll:()=>buttons,ownerDocument:{get activeElement(){return focused}}} as unknown as HTMLElement
 assert.equal(focusProofRepeat(root,run,()=>valid),true);assert.equal(focused,button);assert.equal(clicks,0)
 visible=false;assert.equal(focusProofRepeat(root,run,()=>valid),false)
 visible=true;disabled=true;assert.equal(focusProofRepeat(root,run,()=>valid),false)
 disabled=false;valid=false;assert.equal(focusProofRepeat(root,run,()=>valid),false)
 valid=true;buttons=[button,button];assert.equal(focusProofRepeat(root,run,()=>valid),false)
 assert.equal(clicks,0)
})
test('failure selection, model movement and state searches are pinned to a single recorded result',async()=>{
 const {session,access}=fixture()
 const trace=[{n:1,action:'Init',vars:[{name:'count',value:{kind:'number' as const,text:'0'}}]},{n:2,action:'Step',vars:[{name:'count',value:{kind:'number' as const,text:'1'}}]}]
 const broken=proof(run,'One.tla',{outcome:'broken',trace})
 const owner={...access,read:async(id:string)=>id===run?broken:access.read(id)}
 const parse=(words:string[])=>{const result=parseEvidenceArgs('open',['review',id,'--proof',run,...words,...base])!.action;if(!('run' in result))throw Error();return result}
 assert.equal(await driveLinkedProof(session,parse(['--part','graph','--failure','2']),()=>true,owner),undefined)
 assert.deepEqual(await driveLinkedProof(session,parse(['--part','graph','--failure','1']),()=>true,owner),{run,part:'graph',failure:1,status:'recorded'})
 const search=parseEvidenceArgs('reviews',['proof','search',id,run,'count = 1',...base])!.action;if(!('run' in search))throw Error()
 assert.deepEqual(await driveLinkedProof(session,search,()=>true,owner),{run,part:'graph',failure:1,status:'recorded',query:'count = 1'})
 assert.ok(await driveLinkedProof(session,action('next'),()=>true,owner));assert.equal(session.getState().proof?.run,another)
 assert.equal(await driveLinkedProof(session,action('next-failure'),()=>true,owner),undefined,'wrong open run cannot navigate failures')
})
test('the native proof page opens from a review and Back preserves the route and underlying review position',async(t)=>{
 const previous=useView.getState();t.after(()=>useView.setState(previous,true))
 const {session,access}=fixture()
 useView.setState({screen:'review',openReview:id,trail:[{screen:'work'}]})
 session.getState().step(1)
 assert.ok(await driveLinkedProof(session,action('open'),()=>true,access))
 const before=session.getState(), trail=useView.getState().trail
 assert.ok(await driveLinkedProof(session,action('full'),()=>true,{...access,full:openRunAmong}))
 assert.equal(useView.getState().screen,'proof');assert.equal(useView.getState().openProof,run)
 useView.getState().closeProof()
 assert.equal(useView.getState().screen,'review');assert.equal(useView.getState().openReview,id);assert.deepEqual(useView.getState().trail,trail)
 assert.equal(session.getState().story,before.story);assert.equal(session.getState().proof?.run,run)
})
test('mounted panel dispatch resolves only the right live seat and waits for the panel commit',async(t)=>{
 const oldHost=hostStore.getState(),oldView=useView.getState(),home='/fixture/evidence-drive';const exact={...review,memoryScope:`host:${home}`}
 const session=createSession(exact,createReviewMemory())
 const unregister=registerActiveReviewSession({reviewId:id,session,place:'fixture',shown:shownPlaces(null),workspaceEpoch:98,workspaceReady:()=>true})
 hostStore.setState({home,epoch:98,link:'open',owner:{state:'live',limits:{images:0,imageBytes:0}},snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
 useView.setState({screen:'review',openReview:id})
 let commit=()=>{}, toggles=0
 const read=()=>({open:true,written:'native'}), toggle=(want:boolean)=>{toggles++;assert.equal(want,false);commit=()=>bindEvidencePanel(session,{read,toggle,open:false})}
 const remove=bindEvidencePanel(session,{read,toggle,open:true})
 t.after(()=>{remove();unregister();hostStore.setState(oldHost,true);useView.setState(oldView,true)})
 const ask=parseEvidenceArgs('reviews',['show',id,'--part','description',...base])!.action
 assert.deepEqual((await dispatchReviewEvidence(ask,()=>true))?.state,{part:'description',data:{open:true,written:'native'}})
 assert.equal(await dispatchReviewEvidence({...ask,head:'c'.repeat(40)},()=>true),undefined)
 const close=parseEvidenceArgs('reviews',['evidence','close',id,'steps',...base])!.action
 const closing=dispatchReviewEvidence(close,()=>true);assert.equal(toggles,1);commit()
 assert.deepEqual((await closing)?.state,{part:'steps',open:false})
 hostStore.setState({epoch:99});assert.equal(await dispatchReviewEvidence(ask,()=>true),undefined)
})
