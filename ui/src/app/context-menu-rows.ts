import { MAIN_CANVAS } from '#shared/protocol/canvas.ts'
import { canvasNow,canvasShowingNow,mainCanvasInMenu } from '@/features/canvas-panel/controls.ts'
import { canvasKey, isOpen, labelFor } from '@/features/canvas-panel/rules.ts'
import { useCanvasBoards } from '@/features/canvas-panel/store.ts'
import { openMountedCanvas } from './canvas-window.ts'
import type { Control, ShellLanding, UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Drawn=(node:Element|null|undefined)=>node is HTMLElement
type Reachable=(node:HTMLElement,disabledPresentation?:boolean)=>boolean
const toolLabels={reload:'Reload',save:'Save',external:'Open in the browser',close:'Close the canvas'} as const
const clean=(label:string)=>label.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu,' ').trim().slice(0,128)
const disabled=(node:HTMLElement)=>node.matches(':disabled,[aria-disabled="true"]')
const scope=(node:HTMLElement)=> {
  const method=node.dataset.nativeCanvasMenu
  const group=node.closest<HTMLElement>('[data-canvas-controls]')
  const owner=method==='open'?MAIN_CANVAS:group?.dataset.canvasControls
  if(!owner||!method||owner!==MAIN_CANVAS&&!/^[0-9a-f]{8}$/.test(owner))return
  if(method==='open'?!!group||!mainCanvasInMenu():canvasShowingNow()?.owner!==owner)return
  const state=canvasNow(owner),key=canvasKey(state)
  if(!isOpen(state)||key!==(group??node).dataset.nativeCanvasKey||owner===MAIN_CANVAS&&useCanvasBoards.getState().dev)return
  const label=method==='open'||method==='focus'?labelFor(state.url,state.title,state.kind):Object.hasOwn(toolLabels,method)?toolLabels[method as keyof typeof toolLabels]:undefined
  if(!label)return
  const canvasId=owner===MAIN_CANVAS?owner:`durable:${owner}`
  // Browser/OS and mutation controls are visible but use their existing dedicated Canvas toolbar/handoff family.
  const view=useView.getState()
  const canChoose=(method==='open'||method==='focus')&&state.kind==='drawing'&&!view.previewFrom&&!view.previewReturn
  return {method,owner,key,label:clean(label),canvasId,canChoose}
}
export function canvasMenuControls(row:HTMLElement,drawn:Drawn,reachable:Reachable):Control[] {
  const matches=[...(row.querySelectorAll?.<HTMLElement>('button[data-native-canvas-menu]')??[])].flatMap(node=>{
    if(!drawn(node)||!reachable(node,disabled(node)))return []
    const target=scope(node)
    return target?.label?[{node,target}]:[]
  })
  return matches.flatMap(({node,target})=>{
    if(matches.filter(other=>other.target.owner===target.owner&&other.target.method===target.method).length!==1)return []
    return [{key:JSON.stringify(['canvas-menu',target.owner,target.method,target.key]),owner:node,role:'button',label:target.label,disabled:disabled(node),gestures:target.canChoose&&!disabled(node)?['choose']:[]} satisfies Control]
  })
}
/** A drawing title is navigation/focus only. Enter the exact existing mounted Canvas family, rather than clicking the
 * surrounding toolbar or giving generic access to Canvas content. */
export function chooseCanvasMenu(control:Control,before:UiDriveObservation,row:HTMLElement,page:Document,drawn:Drawn,reachable:Reachable):ShellLanding|undefined {
  if(!canvasMenuControls(row,drawn,reachable).some(candidate=>candidate.owner===control.owner&&candidate.key===control.key&&candidate.gestures?.includes('choose')))return
  const target=scope(control.owner as HTMLElement)
  if(!target?.canChoose)return
  // The central shell checks its authenticated request, current route and takeover immediately before
  // invoking this synchronous landing predicate. The Canvas family rechecks live board/host/focus at each step.
  const pending=openMountedCanvas(target.canvasId,{...before,surface:undefined,menu:undefined},page,node=>drawn(node)&&reachable(node)&&!disabled(node),()=>true)
  return pending&&(observed=>pending(observed)==='selected')
}
