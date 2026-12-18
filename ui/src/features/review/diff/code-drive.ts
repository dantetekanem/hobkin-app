import {isCodeAction,type CodeAction,type CodeReceipt,type CodeMove,type CodeLineProjection,type CodeLine} from 'hobkin/src/cli/review-code-contract.mjs'
import {hashLines,splitLines} from '#shared/review/lines.ts'
import type {ReviewFileContents} from '#shared/review/types.ts'
import {revealLines,rowOfLine,type DiffLine} from '../code/diff-rows.ts'
import {clampShare,codeShare,fileSeen,PANEL_SHARE} from '../state/look.ts'
import type {MemoryState} from '../state/memory.ts'
import {reviewNodesOf,type SessionStore} from '../state/session.ts'
import {codeKey} from './code-keys.ts'
import {cursorIn,rangeOf,rowsOf} from './cursor.ts'
import {storyOrder} from './files.ts'
import {codeViewStore,diffFor,placeOf,startOf} from './view-state.ts'
import type {StoreApi} from 'zustand/vanilla'

const fileMoves:Partial<Record<CodeMove,string>>={'next-file':']','prev-file':'[','next-unseen':'u','prev-unseen':'u'}
const keys:Partial<Record<CodeMove,string>>={first:'Home',last:'End','next-line':'ArrowDown','prev-line':'ArrowUp','next-all':'ArrowDown','prev-all':'ArrowUp','next-hunk':'j','prev-hunk':'k',context:'e',whole:'f'}
/** Reads only the exact reviewed snapshot via the caller's pinned source. No filesystem paths are passed to it. */
export async function actOnReviewCode(session:SessionStore,memory:StoreApi<MemoryState>,action:CodeAction,mayAct:()=>boolean,read:(id:string)=>Promise<ReviewFileContents>):Promise<CodeReceipt|undefined>{
 if(!isCodeAction(action)||!mayAct())return
 const initial=session.getState(), review=initial.review
 const same=()=>mayAct()&&session.getState().review===review&&review.id===action.id&&review.change.head===action.head&&review.change.item===action.layer
 if(!same()||initial.editor)return
 const code=codeViewStore(session,`${review.change.head}:${review.snapshot}`), before=code.getState(), files=storyOrder(review.files,initial.view.story,id=>reviewNodesOf(initial.view,id),id=>initial.nodeOf.get(id))
 const seen=files.map(f=>({id:f.id,seen:fileSeen(review.nodes,f,initial.seen)}))
 const move='move'in action?action.move:undefined
 const panelShare=()=>{
   const {code,nodeOf}=session.getState()
   return codeShare(memory.getState().panelShare,code?nodeOf.get(code):undefined)
 }
 const readState=(file: string|null,side:'added'|'deleted'|null=null,start:number|null=null,end:number|null=null,text:string[]=[],whole=false,rows:CodeLineProjection[]=[],rowsBefore=0,rowsOmitted=0):CodeReceipt=>({action,state:{look:session.getState().look,file:files.find(f=>f.id===file)?.path??null,side,start,end,text,split:memory.getState().splitDiff,whole,seen:file?fileSeen(review.nodes,files.find(f=>f.id===file)!,session.getState().seen):false,code:session.getState().code,panelShare:panelShare(),binary:files.find(f=>f.id===file)?.binary??false,rows,rowsBefore,rowsOmitted}})
 if(move==='focus'||move==='hide'||move==='return'||move==='larger'||move==='smaller'){
   if(move==='focus'){if(initial.look!=='graph'||!initial.openCode())return}
   else if(move==='hide'){if(initial.look!=='graph'||!initial.code)return;initial.closeCode()}
   else if(move==='return'){if(initial.look!=='code')return;initial.setLook('graph')}
   else {if(initial.look!=='graph'||!initial.code)return;const current=panelShare();const next=clampShare(current+(move==='larger'?PANEL_SHARE.step:-PANEL_SHARE.step));if(next===current)return;memory.getState().setPanelShare(next)}
   return same()?readState(null):undefined
 }
 let file=('file'in action?files.find(f=>f.path===action.file):files.find(f=>f.id===initial.diff.file)??files[0])
 if(move&&fileMoves[move]){
   if(initial.look!=='code'||!file)return
   const changed=codeKey({key:fileMoves[move]!,shift:move==='prev-unseen',alt:false},{pane:before.pane,files:seen,file:file.id,diff:null,view:null,cursor:null,split:memory.getState().splitDiff,page:1,filesPage:1})
   file=files.find(f=>f.id===changed?.file)
 }
 if(!file||(!('file'in action)&&initial.look!=='code'&&move!=='resume'))return
 const chosen=file
 let contents:ReviewFileContents
 try{contents=await read(chosen.id)}catch{return}
 if(!same()||session.getState()!==initial||code.getState()!==before||contents.fileId!==chosen.id||contents.path!==chosen.path||contents.binary!==chosen.binary)return
 if(contents.binary&&(contents.base!==null||contents.head!==null||'file'in action&&action.lines||move&&keys[move]))return
 const diff=diffFor(contents),place=placeOf(before.places,chosen.id)
 let view=place.view??startOf(diff),split=memory.getState().splitDiff,pane=before.pane,cursor=cursorIn(rowsOf(diff,view,split),split,place.cursor)
 if('file'in action)pane='diff'
 if('file'in action&&action.lines&&action.side){
   const [start,end]=action.lines.split(':').map(Number) as [number,number],side=action.side
   const text=side==='added'?contents.head:contents.base
   if(text===null||end>splitLines(text).length||end-start+1>2000)return
   view=revealLines(diff,view,side,start,end);cursor={side,line:start,anchor:end,column:side==='deleted'?'old':'new'};pane='diff'
 }else if(move&&keys[move]){
   const changed=codeKey({key:keys[move]!,shift:false,alt:move==='next-all'||move==='prev-all'},{pane:'diff',files:seen,file:chosen.id,diff,view,cursor,split,page:1,filesPage:1})
   if(!changed||!changed.cursor&&!changed.view)return
   cursor=changed.cursor??cursor;view=changed.view??view;pane='diff'
 }else if(move==='single'||move==='split'){split=move==='split'}
 const range=cursor&&pane==='diff'?rangeOf(cursor):null
 const sideText=range?(range.side==='added'?contents.head:contents.base):null
 if(range&&(sideText===null||range.endLine>splitLines(sideText).length||range.endLine-range.startLine+1>2000))return
 const text=range&&sideText!==null?splitLines(sideText).slice(range.startLine-1,range.endLine):[]
 if(new TextEncoder().encode(JSON.stringify(text)).byteLength>24576)return
 const projection=rowsOf(diff,view,split),rows:CodeLineProjection[]=[];let bytes=2
 const rowsBefore=cursor?Math.max(0,rowOfLine(projection,cursor.side,cursor.line)-30):0
 const line=(value:DiffLine):CodeLine=>({kind:value.kind,oldLine:value.oldLine??null,newLine:value.newLine??null,text:value.text})
 for(const row of projection.slice(rowsBefore)){
   const projected:CodeLineProjection=row.type==='gap'?{kind:'gap',hidden:row.hidden}:row.type==='line'?line(row.line):{kind:'split',left:row.left?line(row.left):null,right:row.right?line(row.right):null}
   const length=new TextEncoder().encode(JSON.stringify(projected)).byteLength+1
   if(rows.length>=200||bytes+length>24576)break
   rows.push(projected);bytes+=length
 }
 if(!same())return
 if(move==='mark'&&!initial.toggleFileSeen(chosen.id))return
 if(initial.look!=='code')initial.setLook('code')
 if(session.getState().diff.file!==chosen.id||'file'in action||move!=='read')session.getState().showFile(chosen.id,range)
 code.setState(state=>({pane,files:{...state.files,[chosen.id]:contents}}))
 code.place(chosen.id,{view,cursor,reveal:null})
 memory.getState().setSplitDiff(split)
 session.getState().selectLines(range&&sideText!==null?{kind:'lines',fileId:chosen.id,...range,hash:hashLines(sideText,range.startLine,range.endLine)}:null)
 return same()?readState(chosen.id,range?.side??null,range?.startLine??null,range?.endLine??null,text,view.whole,rows,rowsBefore,projection.length-rows.length):undefined
}
