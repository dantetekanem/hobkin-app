import { test } from 'bun:test'
import { expect } from 'bun:test'
import { isCodeAction, parseCodeArgs } from 'hobkin/src/cli/review-code-contract.mjs'
const identity=['change:fixture:one','--repo','fixture/repo','--head','a'.repeat(40),'--layer','one']
test('closed code grammar pins file, side and range to exact reviewed identity',()=>{
 const parsed=parseCodeArgs('reviews',['code',...identity,'--file','src/example.ts','--side','added','--lines','2:4'])!
 expect(isCodeAction(parsed.action)).toBe(true)
 expect(isCodeAction({...parsed.action, head:'bad'})).toBe(false)
 expect(isCodeAction({...parsed.action, file:'../../outside'})).toBe(false)
 expect(()=>parseCodeArgs('reviews',['code',...identity,'--file','src/example.ts','--side','added','--lines','4:2'])).toThrow()
 expect(parseCodeArgs('reviews',['show', identity[0]!])).toBeUndefined()
})

import sample from '../src/features/review/sample/review.json'
import files from '../src/features/review/sample/files.json'
import type {Review,ReviewFileContents} from '#shared/review/types.ts'
import {createSession} from '../src/features/review/state/session.ts'
import {createReviewMemory,memoryStorage} from '../src/features/review/state/memory.ts'
import {actOnReviewCode} from '../src/features/review/diff/code-drive.ts'
import {codeViewStore} from '../src/features/review/diff/view-state.ts'
import {splitLines} from '#shared/review/lines.ts'
const fixture={...sample,id:identity[0]!,change:{...sample.change,project:'fixture/repo',item:'one',head:'a'.repeat(40)}} as Review
const anchor=fixture.nodes.flatMap(n=>n.anchors).find(a=>a.side==='added'&&fixture.files.some(f=>f.id===a.fileId&&f.status!=='unchanged'))!
const file=fixture.files.find(f=>f.id===anchor.fileId)!
const read=async(id:string)=>{const found=(files as ReviewFileContents[]).find(f=>f.fileId===id);if(!found)throw Error('not captured');return found}
const parsed=(...words:string[])=>parseCodeArgs('reviews',['code',...identity,...words])!.action

test('range follows native selection and retained cursor on Graph return; refuses invalid captured side/range',async()=>{
 const memory=createReviewMemory(memoryStorage()),session=createSession(fixture,memory),state=codeViewStore(session)
 const action=parsed('--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.endLine}`)
 const result=await actOnReviewCode(session,memory,action,()=>true,read)
 expect(result?.state.text).toEqual(splitLines((await read(file.id)).head!).slice(anchor.startLine-1,anchor.endLine))
 expect(session.getState().selection?.fileId).toBe(file.id)
 expect(session.getState().look).toBe('code')
 expect(state.getState().pane).toBe('diff')
 await actOnReviewCode(session,memory,parsed('--move','whole'),()=>true,read)
 expect(state.getState().places[file.id]?.view?.whole).toBe(true)
 await actOnReviewCode(session,memory,parsed('--move','return'),()=>true,read)
 expect(session.getState().look).toBe('graph')
 expect(state.getState().places[file.id]?.cursor?.line).toBe(anchor.startLine)
 const resumed=await actOnReviewCode(session,memory,parsed('--move','resume'),()=>true,read)
 expect(resumed?.state.side).toBe('added');expect(resumed?.state.start).toBe(anchor.startLine);expect(resumed?.state.end).toBe(anchor.endLine)
 const before=session.getState()
 expect(await actOnReviewCode(session,memory,parsed('--file',file.path,'--side','added','--lines','999999:999999'),()=>true,read)).toBeUndefined()
 expect(session.getState()).toBe(before)
})

test('a read returning after the current authority moved cannot select or update the native store',async()=>{
 const memory=createReviewMemory(memoryStorage()),session=createSession(fixture,memory),before=session.getState()
 let allowed=true,resolve!: (contents:ReviewFileContents)=>void
 const pending=new Promise<ReviewFileContents>(r=>resolve=r)
 const action=parsed('--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.startLine}`)
 const attempt=actOnReviewCode(session,memory,action,()=>allowed,()=>pending)
 allowed=false;resolve(await read(file.id))
 expect(await attempt).toBeUndefined()
 expect(session.getState()).toBe(before)
 expect(codeViewStore(session).getState().files).toEqual({})
})


import {matchesReviewDetail} from 'hobkin/src/cli/review-detail-contract.mjs'
test('reads actual old-side rows, walks file and columns and refuses fabricated receipt state',async()=>{
 const memory=createReviewMemory(memoryStorage()),session=createSession(fixture,memory)
 const old=fixture.nodes.flatMap(n=>n.anchors).find(a=>a.side==='deleted')!,target=fixture.files.find(f=>f.id===old.fileId)!
 const action=parsed('--file',target.path,'--side','deleted','--lines',`${old.startLine}:${old.endLine}`)
 const result=await actOnReviewCode(session,memory,action,()=>true,read)
 expect(result?.state.side).toBe('deleted')
 expect(result?.state.text).toEqual(splitLines((await read(target.id)).base!).slice(old.startLine-1,old.endLine))
 expect(result?.state.rows.some(row=>row.kind==='removed')).toBe(true)
 const view={screen:'review',revision:1,visible:true,focus:null,overlay:null,overlayStack:[],selection:fixture.id,reviewDetail:result}
 expect(matchesReviewDetail(action,view)).toBe(true)
 expect(matchesReviewDetail(action,{...view,reviewDetail:{...result,state:{...result!.state,side:'added'}}})).toBe(false)
 expect(matchesReviewDetail(action,{...view,reviewDetail:{...result,state:{...result!.state,unreviewed:true}}})).toBe(false)
 const changed=await actOnReviewCode(session,memory,parsed('--move','next-file'),()=>true,read)
 expect(changed?.state.file).not.toBe(target.path)
 expect((await actOnReviewCode(session,memory,parsed('--move','split'),()=>true,read))?.state.split).toBe(true)
 const selected=await actOnReviewCode(session,memory,parsed('--file',target.path),()=>true,read)
 expect(selected?.state.rows.some(row=>row.kind==='split'&&row.left?.kind==='removed')).toBe(true)
})

test('test evidence starts at half height without replacing a saved panel size',async()=>{
 const memory=createReviewMemory(memoryStorage()),session=createSession(fixture,memory)
 const target=fixture.nodes.find(n=>n.kind==='test'&&n.status&&n.anchors.length)!
 session.getState().showSource(target.id)
 expect(session.getState().code).toBe(target.id)
 expect(memory.getState().panelShare).toBe(null)
 const adjust=(move:string)=>actOnReviewCode(session,memory,parsed('--move',move),()=>true,read)
 expect((await adjust('smaller'))?.state.panelShare).toBeCloseTo(0.45)
 memory.getState().setPanelShare(0.3)
 expect((await adjust('larger'))?.state.panelShare).toBeCloseTo(0.35)
})

test('graph focus opens and resizes its own code panel, closes it without changing graph mode',async()=>{
 const memory=createReviewMemory(memoryStorage()),session=createSession(fixture,memory)
 session.getState().goTo(3)
 const before=session.getState().story
 const operate=(move:string)=>actOnReviewCode(session,memory,parsed('--move',move),()=>true,read)
 expect((await operate('focus'))?.state.code).toBeTruthy()
 expect((await operate('larger'))?.state.panelShare).toBeCloseTo(0.35)
 expect((await operate('smaller'))?.state.panelShare).toBeCloseTo(0.3)
 expect((await operate('hide'))?.state.code).toBeNull()
 expect(session.getState().story).toBe(before)
})


test('binary file navigation has no invented side or lines, and replacement snapshots discard captured cache',async()=>{
 const binary={id:'file:binary',path:'fixture.dat',status:'added' as const,binary:true,additions:0,deletions:0,summarized:true}
 const memory=createReviewMemory(memoryStorage()),session=createSession({...fixture,files:[...fixture.files,binary]},memory)
 const source=async(id:string):Promise<ReviewFileContents>=>id===binary.id?{fileId:id,path:binary.path,base:null,head:null,binary:true}:read(id)
 const selected=await actOnReviewCode(session,memory,parsed('--file',binary.path),()=>true,source)
 expect(selected?.state.binary).toBe(true);expect(selected?.state.rows).toEqual([]);expect(session.getState().selection).toBeNull()
 expect(await actOnReviewCode(session,memory,parsed('--file',binary.path,'--side','added','--lines','1:1'),()=>true,source)).toBeUndefined()
 const old=codeViewStore(session,`${fixture.change.head}:${fixture.snapshot}`);expect(old.getState().files[binary.id]).toBeDefined()
 const replacement=codeViewStore(session,'f'.repeat(64));expect(replacement).not.toBe(old);expect(replacement.getState().files).toEqual({})
})


test('adopting new head clears old selected line evidence before a new captured read',async()=>{
 const memory=createReviewMemory(memoryStorage()),session=createSession(fixture,memory)
 await actOnReviewCode(session,memory,parsed('--file',file.path,'--side','added','--lines',`${anchor.startLine}:${anchor.endLine}`),()=>true,read)
 expect(session.getState().selection).not.toBeNull()
 session.getState().adopt({...fixture,change:{...fixture.change,head:'b'.repeat(40)}})
 expect(session.getState().selection).toBeNull();expect(session.getState().diff.at).toBeNull();expect(session.getState().diff.file).toBe(file.id)
})
