import assert from 'node:assert/strict'
import {readFileSync} from 'node:fs'
import {test} from 'node:test'
import type {Review} from '#shared/review/types.ts'
import {IDLE_STATUS,type OpenedReview} from '#shared/review/status.ts'
import {createReviewMemory,memoryStorage} from '../src/features/review/state/memory.ts'
import {createReviewLoader,type ReviewCommands} from '../src/features/review/loader.ts'
import {createSession} from '../src/features/review/state/session.ts'
import {dispatchNotes} from '../src/features/review/notes/notes-drive.ts'

const sample=JSON.parse(readFileSync(new URL('../src/features/review/sample/review.json',import.meta.url),'utf8')) as Review
const review:Review={...sample,id:'change:fixture:item',snapshot:'a'.repeat(64),change:{...sample.change,project:'fixture',item:'item',head:'a'.repeat(40)}}
const newer:Review={...review,snapshot:'b'.repeat(64),change:{...review.change,head:'b'.repeat(40)}}
const opened=(r:Review):OpenedReview=>({review:r,status:{...IDLE_STATUS(r.id),state:'ready',head:r.change.head},notes:{entries:[],draft:null}})

test('pending failed saves stay bound to captured head and never replay into replacement review',async()=>{
  const storage=memoryStorage();let memory=createReviewMemory(storage),current=opened(review),reject=true
  const writes:any[]=[]
  const command=(async(name:string,args:any)=>{
    if(name==='review.get')return current
    if(name==='review.notes'){writes.push(args);if(reject)throw Error('offline');return {ok:true}}
    return current.status
  }) as ReviewCommands
  let loader=createReviewLoader({id:review.id,scope:'host:fixture',memory,command})
  await loader.load();const first=loader.getState().review!
  memory.getState().addNote(first,{step:first.story[0]!.id,target:{kind:'step'},intent:'comment',text:'offline A'})
  await assert.rejects(loader.saveNotes(),/offline/);assert.equal(writes.at(-1).exactHead,review.change.head);assert.equal(writes.at(-1).snapshot,review.snapshot)
  loader.dispose();memory=createReviewMemory(storage);current=opened(newer);reject=false
  loader=createReviewLoader({id:review.id,scope:'host:fixture',memory,command});await loader.load();const before=writes.length
  assert.equal(memory.getState().notesOf(loader.getState().review!).length,0);await loader.saveNotes();assert.equal(writes.length,before)
  loader.dispose();current=opened(review);loader=createReviewLoader({id:review.id,scope:'host:fixture',memory,command});await loader.load();await loader.saveNotes()
  assert.equal(writes.at(-1).exactHead,review.change.head);assert.equal(writes.at(-1).entries[0].note.text,'offline A');loader.dispose()
})

test('a delayed old denial cannot replace a new revision write; pending removal survives restart',async()=>{
  const storage=memoryStorage();let memory=createReviewMemory(storage),current=opened(review)
  const firstNote={id:'n1',step:review.story[0]!.id,target:{kind:'step' as const},intent:'comment' as const,text:'remove me',author:'user' as const,at:1}
  current={...current,notes:{entries:[{op:'put',note:firstNote}],draft:null}}
  const calls:any[]=[];let rejectA:(error:Error)=>void=()=>{}
  const command=(async(name:string,args:any)=>{
    if(name==='review.get')return current
    if(name==='review.notes'){calls.push(args);if(calls.length===1)await new Promise<void>((_,reject)=>{rejectA=reject});return {ok:true}}
    return current.status
  }) as ReviewCommands
  let loader=createReviewLoader({id:review.id,scope:'host:fixture',memory,command});await loader.load()
  const old=loader.getState().review!;memory.getState().removeNote(old,'n1')
  current=opened(newer);await loader.refresh();const visible=loader.getState().review!
  memory.getState().addNote(visible,{step:visible.story[0]!.id,target:{kind:'step'},intent:'comment',text:'B owns this'})
  rejectA(Error('old reader replaced'));await loader.saveNotes()
  assert.equal(calls.at(-1).exactHead,newer.change.head);assert.equal(calls.at(-1).entries[0].note.text,'B owns this')
  assert.equal(loader.getState().notesError,null)
  loader.dispose();memory=createReviewMemory(storage);current={...opened(review),notes:{entries:[{op:'put',note:firstNote}],draft:null}}
  loader=createReviewLoader({id:review.id,scope:'host:fixture',memory,command});await loader.load();await loader.saveNotes()
  assert.equal(calls.at(-1).exactHead,review.change.head);assert.ok(calls.at(-1).entries.some((entry:any)=>entry.op==='remove'&&entry.id==='n1'));loader.dispose()
})

test('retained operator draft survives storage round-trip and refuses another target or unbound draft',async()=>{
  const storage=memoryStorage();let memory=createReviewMemory(storage),session=createSession(review,memory);session.connect()
  const base={kind:'review-detail' as const,id:review.id,repo:review.change.project,head:review.change.head,layer:review.change.item}
  const list=()=>dispatchNotes({...base,op:'notes-list'},session,memory,()=>true)
  const first=(await list())!;const made=(await dispatchNotes({...base,op:'notes-draft',revision:first.revision,intent:'comment',text:'stay here'},session,memory,()=>true))!
  await dispatchNotes({...base,op:'notes-cancel',revision:made.revision},session,memory,()=>true)
  memory=createReviewMemory(storage);session=createSession(review,memory);session.connect();session.getState().goTo(1)
  const wrong=(await list())!;assert.equal(await dispatchNotes({...base,op:'notes-reopen',revision:wrong.revision},session,memory,()=>true),undefined)
  session.getState().goTo(0);const right=(await list())!;const reopened=await dispatchNotes({...base,op:'notes-reopen',revision:right.revision},session,memory,()=>true);assert.equal(reopened?.draft?.text,'stay here')
  memory=createReviewMemory();session=createSession(review,memory);memory.getState().setDraft(review,{intent:'comment',text:'unknown target'});session.connect()
  const unbound=(await list())!;assert.equal(await dispatchNotes({...base,op:'notes-reopen',revision:unbound.revision},session,memory,()=>true),undefined);assert.equal(memory.getState().of(review).draft?.text,'unknown target')
})
