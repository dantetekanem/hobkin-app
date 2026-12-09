import type { MemoryEntry } from '#shared/protocol/memory.ts'
import type { MemoryDriveOperation } from 'hobkin/src/cli/memory-drive-contract.mjs'

export interface MemoryHandoffRow { memory: MemoryEntry; change?: string; forgotten: boolean }

/** Verify a committed public row matches the model's version and Undo instance, then focus one unique native target.
 * No DOM words, input values, click or activation are used. Scroll is navigation only. */
function rowFor(root:HTMLElement,offer:MemoryHandoffRow){
  const rows=[...root.querySelectorAll<HTMLElement>('[data-memory]')].filter(node=>node.getAttribute('data-memory')===offer.memory.name)
  const row=rows.length===1?rows[0]:undefined
  return row?.isConnected&&row.getAttribute('data-memory-private')==='false'&&row.getAttribute('data-memory-version')===offer.memory.version&&(row.getAttribute('data-memory-change')??undefined)===offer.change?row:undefined
}
/** Scope is provided by the feature; the selector is a closed code constant, never a request value. */
function focusMemoryTarget(controls:()=>readonly HTMLElement[],valid:()=>boolean){
  const candidates=controls(),target=candidates.length===1?candidates[0]:undefined
  const exact=()=>valid()&&controls().length===1&&controls()[0]===target&&target?.isConnected&&!target.matches(':disabled,[aria-disabled="true"]')&&!target.closest('[hidden],[aria-hidden="true"],[inert],[data-base-ui-inert],[data-ending-style]')&&target.getClientRects().length>0
  if(!target||!exact())return false
  target.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
  if(!exact())return false
  const rect=target.getBoundingClientRect(),hit=target.ownerDocument.elementFromPoint((rect.left+rect.right)/2,(rect.top+rect.bottom)/2)
  if(!hit||!target.contains(hit))return false
  target.focus({preventScroll:true})
  return Boolean(exact()&&target.ownerDocument.activeElement===target)
}
export function focusMemoryNew(root:HTMLElement,valid:()=>boolean){
  return focusMemoryTarget(()=>[...root.querySelectorAll<HTMLElement>('[data-memory-new]')],valid)
}
export function focusMemoryControl(root:HTMLElement,offer:MemoryHandoffRow,marker:string,valid:()=>boolean){
  const row=rowFor(root,offer)
  if(!row)return false
  return focusMemoryTarget(()=>rowFor(root,offer)!==row?[]:marker==='row'?[row]:[...row.querySelectorAll<HTMLElement>(marker)],valid)
}
export function focusMemoryEditor(root:HTMLElement,offer:MemoryHandoffRow|undefined,control:'until'|'clear'|'save'|'cancel',valid:()=>boolean){
  const scope=offer?rowFor(root,offer):root
  if(!scope)return false
  const marker={until:'[data-memory-until]',clear:'[data-memory-clear]',save:'[data-memory-save]',cancel:'[data-memory-cancel]'}[control]
  return focusMemoryTarget(()=>{
    if(offer&&rowFor(root,offer)!==scope)return []
    const editors=[...scope.querySelectorAll<HTMLElement>(offer?'[data-memory-editor]':'[data-memory-new-editor] [data-memory-editor]')]
    const editor=editors.length===1?editors[0]:undefined
    return editor?.getAttribute('data-memory-private')==='false'?[...editor.querySelectorAll<HTMLElement>(marker)]:[]
  },valid)
}
export function focusMemoryMenu(root:HTMLElement,offer:MemoryHandoffRow,popup:HTMLElement,control:'make-private'|'copy-name'|'forget',valid:()=>boolean){
  const row=rowFor(root,offer)
  if(!row)return false
  const marker={'make-private':'[data-memory-make-private]','copy-name':'[data-memory-copy-name]',forget:'[data-memory-forget]'}[control]
  return focusMemoryTarget(()=>{
    if(rowFor(root,offer)!==row||!popup.isConnected||!popup.matches('[data-memory-menu][role="menu"][data-open]:not([data-closed])'))return []
    const triggers=[...row.querySelectorAll<HTMLElement>('[data-memory-more][aria-expanded="true"]')]
    if(triggers.length!==1||!popup.id||triggers[0]?.getAttribute('aria-controls')!==popup.id)return []
    return [...popup.querySelectorAll<HTMLElement>(marker)]
  },valid)
}
interface Offer { mount: object; stamp: string|null; rows: readonly MemoryHandoffRow[]; dirty: boolean }
interface Pin { mount: object; stamp: string|null; name: string; version: string; change?: string; forgotten: boolean }

/** A mounted offer, not an authority to save. The receipt contains no words or memory name. Private rows are never
 * eligible, including forgotten rows. Unkept/past rows need a human explicitly copying their control receipt. */
export function createMemoryHandoffs(current:()=>Offer|undefined, random:()=>string) {
  let offered: {token:string;pin:Pin}|undefined
  const select=(state:Offer,name:string)=>{
    const rows=state.rows.filter(row=>row.memory.name===name)
    return rows.length===1?rows[0]:undefined
  }
  return {
    issue(name:string,human:boolean){
      const state=current(); if(!state||state.dirty)return
      const row=select(state,name), memory=row?.memory
      if(!row||!memory?.version||memory.private||(!human&&(memory.unconfirmed||memory.past||row.forgotten)))return
      const token=random()
      offered={token,pin:{mount:state.mount,stamp:state.stamp,name,version:memory.version,change:row.change,forgotten:row.forgotten}}
      return token
    },
    resolve(receipt:string,operation:MemoryDriveOperation,editor?:string){
      if(!offered||offered.token!==receipt)return
      const {pin}=offered,state=current()
      if(!state||(state.dirty&&editor!==pin.name)||state.mount!==pin.mount||state.stamp!==pin.stamp)return
      const row=select(state,pin.name)
      if(!row||row.memory.private||row.memory.version!==pin.version||row.change!==pin.change||row.forgotten!==pin.forgotten)return
      if(operation==='undo'?!row.change:row.forgotten||operation==='keep'&&!row.memory.unconfirmed)return
      return row
    },
    clear(){offered=undefined},
  }
}
