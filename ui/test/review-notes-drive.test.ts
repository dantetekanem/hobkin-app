import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import { useReviewAgent } from '../src/features/review/agent/agent-store.ts'
import { hashLines } from '#shared/review/lines.ts'
import { createReviewMemory, memoryStorage } from '../src/features/review/state/memory.ts'
import { createSession } from '../src/features/review/state/session.ts'
import { dispatchNotes, stageReviewDiscussion } from '../src/features/review/notes/notes-drive.ts'
import { agentDraftOf, changeAgentDraft } from '../src/features/work/use-agent-draft.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { useView } from '../src/app/view-store.ts'
import { hostStore } from '../src/lib/host/client.ts'

import { registerActiveReviewSession } from '../src/features/review/state/live-session.ts'
import { shownPlaces } from '../src/features/review/state/cursor.ts'
import { matchesNotes, parseNotesArgs, type NotesAction } from '../../packages/hobkin/src/cli/review-notes-contract.mjs'

const sample = JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json', import.meta.url), 'utf8')) as Review
const review: Review = {...sample,id:'change:fixture:item',change:{...sample.change,project:'fixture',item:'item',head:'a'.repeat(40)}}
const base = {kind:'review-detail' as const,id:review.id,repo:review.change.project,head:review.change.head,layer:review.change.item}
function fixture(){
  const memory=createReviewMemory(memoryStorage()),session=createSession(review,memory)
  session.connect()
  useReviewAgent.setState({agents:{}})
  const run = (action: NotesAction, command?: Parameters<typeof dispatchNotes>[4], readFile?: Parameters<typeof dispatchNotes>[5]) => dispatchNotes(action,session,memory,()=>true,command,readFile)
  const list = () => run({...base,op:'notes-list'})
  return {session,memory,run,list}
}

test('closed notes command grammar, observed revisions and user drafts without publication',async()=>{
  const {run,list,memory,session}=fixture()
  const first=(await list())!
  const args=['add',review.id,'--repo','fixture','--head',review.change.head,'--layer','item','--revision',first.revision,'--intent','comment','--text','kept locally']
  const action=parseNotesArgs('notes',args)!.action
  assert.equal(await run({...action,head:'b'.repeat(40)}),undefined)
  assert.equal(await run({...action,repo:'wrong-repository'}),undefined)
  const kept=(await run(action))!
  const observedReceipt={screen:'review',selection:review.id,visible:true,reviewDetail:{action,state:kept}}
  assert.equal(matchesNotes(action,observedReceipt),true)
  assert.equal(matchesNotes(action,{...observedReceipt,reviewDetail:{action,state:{...kept,notes:[{...kept.notes[0],author:'hobkin'}]}}}),false)
  assert.equal(kept.notes[0]?.author,'user');assert.equal(kept.notes[0]?.sent,undefined)
  assert.equal(await run(action),undefined)
  const note=kept.notes[0]!
  memory.getState().addNote(review,{step:note.step,target:note.target,intent:'comment',text:'agent owned',author:'hobkin'})
  const newer=(await list())!
  assert.equal(await run({...base,op:'notes-remove',revision:newer.revision,note:newer.notes[1]!.id}),undefined)
  const edited=await run({...base,op:'notes-edit',revision:newer.revision,note:note.id,intent:'question',text:'question'})
  assert.equal(edited?.notes[0]?.intent,'question')
  const drafted=await run({...base,op:'notes-draft',revision:edited!.revision,intent:'comment',text:'retained'})
  assert.equal(drafted?.editor?.step,first.target?.step)
  assert.equal(await run({...base,op:'notes-add',revision:drafted!.revision,intent:'comment',text:'overwrite'}),undefined)
  const cancelled=await run({...base,op:'notes-cancel',revision:drafted!.revision})
  assert.equal(cancelled?.draft?.text,'retained'); assert.equal(cancelled?.editor,null)
  const at=session.getState().story.step
  session.getState().goTo(at+1)
  const moved=(await list())!;assert.notDeepEqual(moved.target,cancelled?.target)
  assert.equal(await run({...base,op:'notes-reopen',revision:moved.revision}),undefined)
  session.getState().goTo(at)
  const returned=(await list())!
  const reopened=await run({...base,op:'notes-reopen',revision:returned.revision})
  assert.equal(reopened?.draft?.text,'retained');assert.ok(reopened?.editor)
  assert.equal((await run({...base,op:'notes-save',revision:reopened!.revision}))?.notes.at(-1)?.text,'retained')
  assert.equal(memory.getState().of(review).draft,null)
  assert.equal(session.getState().editor,null)
})

test('discussion requires injected guarded admission; refusal preserves waiting questions',async()=>{
  const {run,list}=fixture(); useReviewAgent.getState().know(review.id,'inert-review-agent'); useReviewAgent.getState().setOpen(review.id,true); const before=(await list())!
  const added=(await run({...base,op:'notes-add',revision:before.revision,intent:'question',text:'why?'}))!
  const action={...base,op:'notes-discuss' as const,revision:added.revision}
  assert.equal(await run(action),undefined)
  let received=0
  const refused=await run(action,async()=>{received++;return {status:'declined'}})
  assert.equal(refused?.discussion,'declined');assert.equal(refused?.notes.length,1)
  const admitted=await run({...action,revision:refused!.revision},async(request)=>{
    assert.equal(request.id,review.id);assert.match(request.text!,/why\?/);received++;return {status:'admitted',recipient:'inert-review-agent'}
  })
  assert.equal(admitted?.discussion,'admitted');assert.ok(admitted?.notes[0]?.sent);assert.equal(received,2)
})

test('graph notes follow the observed wire and node, show and remove only the chosen user note',async()=>{
  const {run,list,session}=fixture()
  const edge=review.edges.find(e=>session.getState().edgeOf.has(e.id))!
  session.getState().openWire(edge.id)
  const wire=(await list())!;assert.deepEqual(wire.target?.target,{kind:'wire',wire:edge.id})
  const saved=(await run({...base,op:'notes-add',revision:wire.revision,intent:'comment',text:'wire question'}))!
  session.getState().openWire(null)
  const away=(await list())!
  const shown=await run({...base,op:'notes-show',revision:away.revision,note:saved.notes[0]!.id})
  assert.equal(shown?.shown,saved.notes[0]?.id);assert.equal(session.getState().wire,edge.id)
  const removed=await run({...base,op:'notes-remove',revision:shown!.revision,note:saved.notes[0]!.id})
  assert.equal(removed?.notes.length,0)
  session.getState().openWire(null)
  const node=review.nodes.find(n=>session.getState().view.nodes.some(shown=>shown.id===n.id))!
  session.setState({pointed:node.id})
  const pointed=(await list())!
  const kept=await run({...base,op:'notes-add',revision:pointed.revision,intent:'question',text:'node question'})
  assert.equal(kept?.notes[0]?.target.kind,'node')
})

test('line notes validate both sides and exact observed hash including file read races',async()=>{
  const files=JSON.parse(readFileSync(new URL('../src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
  const file=files.find(f=>f.head&&f.base&&f.head!==f.base)!
  const {run,list,session}=fixture()
  session.getState().setLook('code');session.getState().showFile(file.fileId)
  const selection={kind:'lines' as const,fileId:file.fileId,side:'deleted' as const,startLine:1,endLine:1,hash:hashLines(file.base!,1,1)}
  session.getState().selectLines(selection)
  const observed=(await list())!;assert.deepEqual(observed.target?.target,selection)
  const add={...base,op:'notes-add' as const,revision:observed.revision,intent:'comment' as const,text:'line anchor'}
  assert.equal(await run(add,undefined,async()=>({...file,base:'wrong line'})),undefined)
  assert.equal(await run(add,undefined,async()=>{session.getState().selectLines({...selection,side:'added'});return file}),undefined)
  session.getState().selectLines(selection)
  const fresh=(await list())!
  const saved=(await run({...add,revision:fresh.revision},undefined,async()=>file))!
  assert.deepEqual(saved.notes[0]?.target,selection)
})

test('stage exact mounted inert recipient without changing preexisting words or claiming an answer',async()=>{
  const {run,list,session}=fixture();const recipient='inert-pane';const agent=hobkinAgentId(recipient)
  useView.setState({screen:'review',openReview:review.id})
  const register=()=>registerActiveReviewSession({reviewId:review.id,session,place:'fixture',shown:shownPlaces(null)})
  let unregister=register()
  useReviewAgent.getState().know(review.id,recipient);useReviewAgent.getState().setOpen(review.id,true)
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document')
  const box={dataset:{agentInput:agent},isConnected:true,disabled:false,readOnly:false,value:'',closest:()=>({querySelector:()=>null}),focus:()=>{doc.activeElement=box}}
  const pane={dataset:{reviewAgent:review.id},isConnected:true,querySelectorAll:()=>[box]}
  const doc:{activeElement:unknown;querySelectorAll:()=>unknown[]}={activeElement:null,querySelectorAll:()=>[pane]}
  Object.defineProperty(globalThis,'document',{configurable:true,value:doc})
  try {
    const observed=(await list())!
    const ask={...base,op:'notes-ask' as const,revision:observed.revision,text:'read this?'}
    changeAgentDraft(agent,'existing human text')
    assert.equal((await run(ask,stageReviewDiscussion))?.discussion,'declined');assert.equal(agentDraftOf(agent),'existing human text')
    changeAgentDraft(agent,'')
    pane.dataset.reviewAgent='change:fixture:someone-else'
    assert.equal((await run(ask,stageReviewDiscussion))?.discussion,'declined');assert.equal(agentDraftOf(agent),'')
    pane.dataset.reviewAgent=review.id
    assert.equal((await run(ask,stageReviewDiscussion))?.discussion,'requested');assert.match(agentDraftOf(agent),/read this\?/);assert.equal(doc.activeElement,box)
    unregister();assert.equal(agentDraftOf(agent),'')
    unregister=register()
    assert.equal((await run(ask,stageReviewDiscussion))?.discussion,'requested')
    changeAgentDraft(agent,'human rewrote the draft');unregister();assert.equal(agentDraftOf(agent),'human rewrote the draft')
    changeAgentDraft(agent,'');unregister=register()
    assert.equal(await run(ask,async(request,stillCurrent)=>{useReviewAgent.getState().know(review.id,'replacement');assert.equal(stillCurrent(),false);return {status:'admitted',recipient:request.recipient!}}),undefined)
  }finally{
    unregister();changeAgentDraft(agent,'');if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document')
  }
})

test('first exact native Ask and waiting Discuss stage a human control, never send',async()=>{
  const {run,list,session,memory}=fixture()
  const oldHost=hostStore.getState(),oldView=useView.getState()
  const previous=Object.getOwnPropertyDescriptor(globalThis,'document')
  hostStore.setState({home:'/fixture/inert',epoch:42,snapshotReady:true,snapshot:{...oldHost.snapshot,connection:'connected'}})
  useView.setState({screen:'review',openReview:review.id})
  let sends=0,hidden=false,dialog=false,replaceOnFocus=false
  const doc={activeElement:null as unknown,defaultView:{getComputedStyle:()=>({visibility:'visible'})},querySelectorAll:()=>dialog?[modal]:[]}
  const control=()=>({isConnected:true,getClientRects:()=>[{}],closest:()=>null,matches:()=>false,focus(){doc.activeElement=this;if(replaceOnFocus)session.setState({review:{...review}})},click(){sends++},dispatchEvent(){sends++}})
  const modal=control(),discuss=control(),send=control()
  const input={...control(),readOnly:false,get value(){return memory.getState().of(review).draft?.text??''}}
  const root={isConnected:true,ownerDocument:doc,querySelectorAll:(selector:string)=>selector==='textarea[data-rv-ask-input]'&&!hidden&&session.getState().editor?.ask?[input]:selector==='button[data-rv-ask-send]'&&session.getState().editor?.ask?[send]:selector==='button[data-discuss]'&&!hidden?[discuss]:[]}
  const register=()=>registerActiveReviewSession({reviewId:review.id,session,place:'fixture',shown:shownPlaces(null),workspaceEpoch:42,workspaceReady:()=>true,workspaceRoot:()=>root as unknown as HTMLElement})
  let unregister=register()
  Object.defineProperty(globalThis,'document',{configurable:true,value:doc})
  try{
    const files=JSON.parse(readFileSync(new URL('../src/features/review/sample/files.json',import.meta.url),'utf8')) as ReviewFileContents[]
    const file=files.find(f=>f.head&&f.base&&f.head!==f.base)!
    session.getState().setLook('code');session.getState().showFile(file.fileId)
    const selection={kind:'lines' as const,fileId:file.fileId,side:'added' as const,startLine:1,endLine:1,hash:hashLines(file.head!,1,1)}
    session.getState().selectLines(selection)
    const observed=(await list())!
    const ask={...base,op:'notes-ask' as const,revision:observed.revision,text:'First question?'}
    hidden=true;assert.equal((await run(ask,stageReviewDiscussion,async()=>file))?.discussion,'declined');hidden=false
    dialog=true;assert.equal((await run(ask,stageReviewDiscussion,async()=>file))?.discussion,'declined');dialog=false
    const staged=await run(ask,stageReviewDiscussion,async()=>file)
    assert.equal(staged?.discussion,'requested');assert.equal(staged?.draft?.text,ask.text)
    assert.deepEqual(staged?.editor,{...observed.target,ask:true});assert.deepEqual(staged?.draft?.binding?.target,selection)
    assert.equal(staged?.draft?.binding?.head,review.change.head);assert.equal(staged?.draft?.binding?.snapshot,review.snapshot)
    assert.equal(doc.activeElement,input);assert.deepEqual(session.getState().selection,selection)
    assert.equal(staged?.notes.length,0);assert.equal(staged?.agent.pending.length,0);assert.equal(staged?.agent.recipient,null)
    assert.equal(await run({...ask,revision:staged!.revision},stageReviewDiscussion,async()=>file),undefined)
    unregister();assert.equal(memory.getState().of(review).draft,null);assert.equal(session.getState().editor,null)
    unregister=register()
    const queued=await run({...base,op:'notes-add',revision:(await list())!.revision,intent:'question',text:'waiting question'},undefined,async()=>file)
    const focused=await run({...base,op:'notes-discuss',revision:queued!.revision},stageReviewDiscussion,async()=>file)
    assert.equal(focused?.discussion,'requested');assert.equal(doc.activeElement,discuss);assert.deepEqual(focused?.notes,queued?.notes)
    assert.equal(focused?.notes[0]?.sent,undefined);assert.equal(focused?.agent.pending.length,0);assert.equal(focused?.agent.recipient,null)
    replaceOnFocus=true
    assert.equal(await run({...ask,revision:(await list())!.revision},stageReviewDiscussion,async()=>file),undefined)
    assert.equal(memory.getState().of(review).draft,null);assert.equal(session.getState().editor,null)
    replaceOnFocus=false
    session.setState({review})
    const second=await run({...ask,revision:(await list())!.revision},stageReviewDiscussion,async()=>file)
    assert.equal(second?.discussion,'requested')
    memory.getState().setDraft(review,{...second!.draft!,text:'Human edits this'})
    unregister();assert.equal(memory.getState().of(review).draft?.text,'Human edits this')
    unregister=register()
    assert.equal(await run({...ask,revision:(await list())!.revision},stageReviewDiscussion,async()=>file),undefined)
    assert.equal(memory.getState().of(review).draft?.text,'Human edits this')
    assert.equal(sends,0)
  }finally{
    unregister();hostStore.setState(oldHost,true);useView.setState(oldView,true);if(previous)Object.defineProperty(globalThis,'document',previous);else Reflect.deleteProperty(globalThis,'document')
  }
})
