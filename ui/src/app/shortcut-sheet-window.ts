import type {ShortcutSheetAction,ShortcutSheetReceipt} from 'hobkin/src/cli/shortcut-sheet-contract.mjs'
import type {UiDriveObservation} from './ui-drive.ts'

type NativeSheet = {panel:()=>HTMLElement|null; prior:()=>HTMLElement|null; open:()=>boolean; close:()=>boolean}
const sheets=new WeakMap<HTMLElement,NativeSheet>()
/** Native Settings owns the state, prior focus and portal. The trigger is the mounted registration key. */
export function registerShortcutSheet(trigger:HTMLElement,sheet:NativeSheet) {
  sheets.set(trigger,sheet)
  return ()=>{if(sheets.get(trigger)===sheet)sheets.delete(trigger)}
}

type Observation=Pick<UiDriveObservation,'screen'|'routeKey'|'visible'|'owner'|'overlay'|'overlayStack'|'surface'|'focus'>
const clear=(view:Observation)=>!view.overlay&&!view.overlayStack?.length&&!view.surface
export async function driveShortcutSheet(action:ShortcutSheetAction,page:Document,observe:()=>Observation,drawn:(node:HTMLElement|null|undefined,covered?:boolean)=>node is HTMLElement,reachable:(node:HTMLElement)=>boolean,mayAct:()=>boolean,wait:()=>Promise<void>):Promise<{receipt:ShortcutSheetReceipt;focus:string}|undefined> {
  const current=()=>mayAct()&&page.hasFocus()&&page.visibilityState==='visible'
  const owner=page.querySelector<HTMLElement>('[data-active-canvas-screen="settings"] [data-canvas-screen="settings"] > [data-ui-drive-content]')
  const trigger=owner?.querySelector<HTMLElement>('[data-ui-shortcuts-trigger]')
  const sheet=trigger&&sheets.get(trigger)
  if(!current()||!owner||!trigger||!sheet||owner.querySelectorAll('[data-ui-shortcuts-trigger]').length!==1)return
  const stillHere=()=>current()&&owner.isConnected&&trigger.isConnected&&sheets.get(trigger)===sheet&&owner.contains(trigger)&&page.querySelector('[data-active-canvas-screen="settings"] [data-canvas-screen="settings"] > [data-ui-drive-content]')===owner
  const inSettings=(view:Observation)=>stillHere()&&view.visible&&view.screen==='settings'&&view.routeKey==='settings'
  const isDrawn=(node:HTMLElement):boolean=>drawn(node,true)
  const foreignDialog=(node:HTMLElement|null)=>[...page.querySelectorAll<HTMLElement>('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]')].some(other=>other!==node&&!other.matches('[data-agents-dock]')&&(isDrawn(other)||other.matches('dialog[open]')||other.getClientRects().length>0&&other.hasAttribute('data-starting-style')))
  const ownPanel=(view:Observation,node:HTMLElement|null)=>inSettings(view)&&view.overlay==='dialog'&&view.overlayStack?.length===1&&view.overlayStack[0]==='dialog'&&!view.surface&&drawn(node)&&reachable(node)&&node.matches('[data-settings-shortcut-sheet][role="dialog"][data-open]:not([data-closed])')&&!foreignDialog(node)
  let view=observe(), panel=sheet.panel()
  if(!inSettings(view))return
  if(action.op==='open') {
    if(view.owner!==owner||!clear(view)||panel||page.activeElement?.closest('input:not([type="button"], [type="submit"], [type="checkbox"], [type="radio"], [type="range"]), textarea, select, [contenteditable]:not([contenteditable="false"]), iframe')||!sheet.open())return
  } else if(!ownPanel(view,panel)||view.focus!=='overlay'||!panel?.contains(page.activeElement))return
  const prior=sheet.prior()
  if(action.op==='close') {
    if(!prior?.isConnected||!sheet.close())return
  }
  while(stillHere()) {
    view=observe()
    if(!inSettings(view))return
    const next=sheet.panel()
    if(foreignDialog(next)||!next&&!clear(view))return
    if(action.op==='close') {
      if(!next&&clear(view)&&view.owner===owner&&page.activeElement===prior&&view.focus)return {receipt:{op:'close',status:'focus-restored',text:null},focus:view.focus}
      // The only transitional layer allowed is the closing native sheet itself.
      if(next&&next!==panel||!clear(view)&&view.overlay!=='dialog'||view.overlayStack?.some(kind=>kind!=='dialog')||(view.overlayStack?.length??0)>1)return
    } else {
      panel??=next
      if(next!==panel)return
      if(ownPanel(view,next)&&view.focus==='overlay'&&next?.contains(page.activeElement)) {
        const list=next.querySelector<HTMLElement>('[data-ui-shortcut-list]')
        const text=list?.innerText??list?.textContent
        if(text?.trim()&&text.length<=12000)return {receipt:{op:action.op,status:'displayed',text},focus:'overlay'}
        return
      }
      if(action.op==='read'||!clear(view)&&view.overlay!=='dialog'||view.overlayStack?.some(kind=>kind!=='dialog')||(view.overlayStack?.length??0)>1)return
    }
    await wait()
  }
}
