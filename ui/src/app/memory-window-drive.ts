import type { MemoryDriveAction, MemoryDriveReceipt } from 'hobkin/src/cli/memory-drive-contract.mjs'
import type { MemoryFilter } from '@/features/memory/groups.ts'
import { createMemoryHandoffs, focusMemoryControl, focusMemoryEditor, focusMemoryMenu, focusMemoryNew, type MemoryHandoffRow } from '@/features/memory/drive-handoffs.ts'
import { NEW_DRAFT } from '@/features/memory/store.ts'
import { memoryStore, openMemory } from '@/features/memory/use-memories.ts'
import { hostStore } from '@/lib/host/client.ts'
import { useView } from './view-store.ts'

interface NativeMemoryPage {
  root: HTMLElement
  current(): {filter:MemoryFilter;query:string}
  select(filter:MemoryFilter,query:string):void
}
let page:NativeMemoryPage|undefined
const dirty=()=>{
  const state=memoryStore.getState()
  return Object.keys(state.drafts).length>0||Object.keys(state.busy).length>0||state.nowEdit!==null||state.nowBusy
}
function currentRows(){
  const state=memoryStore.getState(),host=hostStore.getState()
  if(!page?.root.isConnected||useView.getState().screen!=='memory'||!host.home||!host.snapshotReady||host.snapshot.connection!=='connected'||!state.open||!state.list||state.list.unavailable||state.problem||state.reading||state.stale)return
  const rows:MemoryHandoffRow[]=state.list.memories.map(memory=>({memory,change:state.saved[memory.name],forgotten:false}))
  for(const {entry,change} of Object.values(state.forgotten))rows.push({memory:entry,change,forgotten:true})
  return {mount:page,stamp:JSON.stringify([host.home,host.epoch,state.stamp]),rows,dirty:dirty()}
}
const handoffs=createMemoryHandoffs(currentRows,()=>crypto.randomUUID().replaceAll('-',''))

/** The generic contextual menu may see only the already-focused, live public row (or its own opened menu).
 * Recheck the committed row against the model without projecting its identity or any memory data. */
export function currentMemoryMenuTrigger(node:HTMLElement,owner:HTMLElement,opened:boolean){
  const current=currentRows(),root=current?.mount.root
  if(!current||current.dirty||!root||!owner.contains(root)||!root.contains(node)||!node.isConnected||!node.matches('button[data-memory-more]'))return false
  const row=node.closest<HTMLElement>('[data-memory]')
  if(!row||row.getAttribute('data-memory-private')!=='false')return false
  const name=row.getAttribute('data-memory'),version=row.getAttribute('data-memory-version')
  const matches=current.rows.filter(item=>item.memory.name===name)
  const nativeRows=[...root.querySelectorAll<HTMLElement>('[data-memory]')].filter(item=>item.getAttribute('data-memory')===name)
  const live=matches.length===1?matches[0]:undefined
  if(!live||live.forgotten||live.memory.private||live.memory.unconfirmed||live.memory.past||!version||live.memory.version!==version||(row.getAttribute('data-memory-change')??undefined)!==live.change||nativeRows.length!==1||nativeRows[0]!==row)return false
  const triggers=row.querySelectorAll('[data-memory-more]')
  if(triggers.length!==1||triggers[0]!==node)return false
  const active=node.ownerDocument.activeElement
  return opened?node.getAttribute('aria-expanded')==='true':active===row||active===node
}
/** The page's actual mount, not a synthetic DOM attribute. Leaving invalidates all receipts. */
export function mountMemoryDrive(mounted:NativeMemoryPage){
  page=mounted;handoffs.clear()
  return()=>{if(page===mounted){page=undefined;handoffs.clear()}}
}
/** Triggered by the native row menu only, never by an agent drive operation. The capability holds no contents. */
export function memoryControlReceipt(name:string,version:string|undefined,change:string|undefined){
  const state=currentRows(),rows=state?.rows.filter(row=>row.memory.name===name)
  if(!version||rows?.length!==1||rows[0]?.memory.version!==version||rows[0].change!==change)return
  return handoffs.issue(name,true)
}
/** Only native navigation/focus. No CLI route can enter a draft, click an effect, read record words or copy a name. */
export async function dispatchMemoryDrive(action:MemoryDriveAction,mayAct:()=>boolean,shown:(screen:string,popup?:HTMLElement,root?:HTMLElement)=>boolean,popup?:HTMLElement):Promise<MemoryDriveReceipt|undefined>{
  const origin=hostStore.getState()
  const hostValid=()=>{const host=hostStore.getState();return mayAct()&&!!origin.home&&host.home===origin.home&&host.epoch===origin.epoch&&host.snapshotReady&&host.snapshot.connection==='connected'}
  const valid=()=>hostValid()&&!dirty()
  if(action.op==='control'){
    const mounted=page
    if(!mounted||!hostValid()||!currentRows()||!shown('memory',popup,mounted.root))return
    const live=()=>hostValid()&&page===mounted&&Boolean(currentRows())&&shown('memory',popup,mounted.root)
    const control=action.control
    let focused=false
    if(control==='new'){
      focused=focusMemoryNew(mounted.root,()=>live()&&!dirty()&&!popup)
    }else if(control==='make-private'||control==='copy-name'||control==='forget'){
      const row=handoffs.resolve(action.target,'privacy')
      if(row&&popup)focused=focusMemoryMenu(mounted.root,row,popup,control,()=>live()&&!dirty()&&Boolean(handoffs.resolve(action.target,'privacy')))
    }else{
      if(popup)return
      const key=()=>{
        const state=memoryStore.getState(),keys=Object.keys(state.drafts)
        return keys.length===1&&!Object.keys(state.busy).length&&!state.nowEdit&&!state.nowBusy?keys[0]:undefined
      }
      const name=key(),state=memoryStore.getState()
      if(!name||state.drafts[name]?.private)return
      const row=action.target==='new'?undefined:handoffs.resolve(action.target,'edit',name)
      if(action.target==='new'?name!==NEW_DRAFT:!row||row.memory.name!==name||state.draftFrom[name]!==row.memory.version)return
      const draft=state.drafts[name]
      const exact=()=>live()&&key()===name&&memoryStore.getState().drafts[name]===draft&&(action.target==='new'||Boolean(handoffs.resolve(action.target,'edit',name))&&memoryStore.getState().draftFrom[name]===row?.memory.version)
      focused=focusMemoryEditor(mounted.root,row,control,exact)
    }
    if(!focused||!live())return
    return {op:'control',status:'human-handoff',private:false,...(action.control==='new'?{control:'new' as const}:{control:action.control,target:action.target})}
  }
  if(!valid())return
  if(action.op!=='open'){
    const row=handoffs.resolve(action.receipt,action.op),mounted=page
    if(!row||!mounted||!shown('memory',undefined,mounted.root))return
    // Privacy's native control is the More menu trigger; Share/Make private must be chosen by the human.
    const marker=action.op==='keep'?'[data-memory-keep]':action.op==='edit'?'[data-row-edit]':action.op==='privacy'?'[data-memory-more]':'[data-row-undo], [data-memory-undo] button'
    const exact=()=>valid()&&page===mounted&&shown('memory',undefined,mounted.root)&&Boolean(handoffs.resolve(action.receipt,action.op))
    if(!exact()||!focusMemoryControl(mounted.root,row,marker,exact)||!exact())return
    return {op:action.op,status:'human-handoff',private:false,receipt:action.receipt}
  }
  openMemory()
  const wait=()=>new Promise<void>(resolve=>setTimeout(resolve,32))
  let mounted:NativeMemoryPage|undefined
  while(valid()){
    if(page&&shown('memory',undefined,page.root)){mounted=page;break}
    await wait()
  }
  if(!mounted||!valid())return
  const filter=action.filter??'all',query=action.query??''
  // Don't change search/filter for an absent or private named row. Both receive the same unavailable reply.
  while(valid()&&page===mounted&&shown('memory',undefined,mounted.root)&&!currentRows()){
    const state=memoryStore.getState()
    if(state.problem||state.list?.unavailable)return
    await wait()
  }
  if(!valid()||page!==mounted||!shown('memory',undefined,mounted.root)||!currentRows())return
  const receipt=action.name?handoffs.issue(action.name,false):undefined
  if(action.name&&!receipt)return
  mounted.select(filter,query)
  while(valid()&&page===mounted&&shown('memory',undefined,mounted.root)){
    const view=mounted.current()
    if(view.filter===filter&&view.query===query){
      const row=receipt?handoffs.resolve(receipt,'edit'):undefined
      if(!action.name||row&&focusMemoryControl(mounted.root,row,'row',()=>valid()&&page===mounted&&shown('memory',undefined,mounted.root)&&Boolean(receipt&&handoffs.resolve(receipt,'edit')))){
        if(valid()&&page===mounted&&shown('memory',undefined,mounted.root))return {op:'open',status:'revealed',private:false,...(receipt?{receipt}:{}),...(action.filter?{filter:action.filter}:{}),...(action.query?{search:true as const}:{})}
        return
      }
    }
    await wait()
  }
}
