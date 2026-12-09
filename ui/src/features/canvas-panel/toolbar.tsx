import { createContext, useContext, useLayoutEffect, useRef } from 'react'
import { canvasControls, handoffControl, type CanvasControl, type CanvasToolbarAction, type CanvasToolbarReceipt } from '../../../../packages/hobkin/src/cli/canvas-window-contract.mjs'
export const CanvasToolbarContext = createContext<{owner:string;key:string} | null>(null)
type Entry = {owner:string;key:string;id:CanvasControl;node:HTMLButtonElement;enabled:boolean;invoke:()=>void;stamp:string}
const mounted = new Set<Entry>()
const nonce = () => crypto.randomUUID().replaceAll('-','')
export function registerCanvasToolbar(entry:Omit<Entry,'stamp'>) {
  const row={...entry,stamp:nonce()}; mounted.add(row)
  return () => { mounted.delete(row) }
}
export function useCanvasToolbar(id:CanvasControl, invoke:()=>void, enabled=true, explicit?:{owner:string;key:string}) {
  const context = useContext(CanvasToolbarContext), scope = explicit ?? context
  const node = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (!scope || !node.current) return
    return registerCanvasToolbar({...scope,id,node:node.current,enabled,invoke})
  })
  return node
}
const revisions = new Map<string,{signature:string;revision:string}>()
/** Only explicitly registered, mounted React button handlers. No DOM click or embedded content. */
export function inspectCanvasToolbar(action:CanvasToolbarAction, owner:string, key:string, usable:(node:HTMLElement,disabled:boolean)=>boolean, mayAct:()=>boolean, lifetime:string = ""):CanvasToolbarReceipt | 'stale' | 'unavailable' {
  const entries = [...mounted].filter(row=>row.owner===owner && row.key===key && row.node.isConnected && usable(row.node,!row.enabled))
  const selected = canvasControls.map(id=>{const rows=entries.filter(row=>row.id===id);return rows.length===1?rows[0]:undefined})
  const signature = JSON.stringify([lifetime,key,...selected.map(e=>e ? [e.stamp,e.enabled,!e.node.disabled] : null)])
  let held = revisions.get(owner)
  if (!held || held.signature!==signature) {held={signature,revision:nonce()};revisions.set(owner,held)}
  const controls:CanvasToolbarReceipt['controls'] = canvasControls.map((id,i)=>({id,state:!selected[i]?'unavailable':!selected[i]!.enabled||selected[i]!.node.disabled?'disabled':handoffControl(id)?'handoff':'enabled'}))
  const result:CanvasToolbarReceipt = {owner:action.owner,revision:held.revision,controls,receipt:null}
  if (!mayAct()) return 'stale'
  if (action.op==='status') return result
  if (action.revision!==held.revision) return 'stale'
  const row=selected[canvasControls.indexOf(action.control)]
  if (!row || !row.enabled || row.node.disabled || !mounted.has(row) || !usable(row.node,false)) return 'unavailable'
  if (!mayAct() || !mounted.has(row) || !row.node.isConnected || row.node.disabled) return 'stale'
  // OS handoffs are named receipts requiring the human to use the actual visible button.
  if (!handoffControl(row.id)) { revisions.delete(owner); row.invoke() }
  return {...result,receipt:{control:row.id,status:handoffControl(row.id)?'human-handoff':'dispatched'}}
}
