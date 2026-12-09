import type { SetupControlsAction, SetupControlsReceipt } from 'hobkin/src/cli/setup-controls-contract.mjs'
import type { UiDriveObservation } from './ui-drive.ts'

export type MountedSetupControl = (action:SetupControlsAction, mayAct:()=>boolean) => (()=>SetupControlsReceipt|undefined)|undefined
const owners = new WeakMap<HTMLElement,MountedSetupControl>()
export function bindSetupControls(root:HTMLElement,control:MountedSetupControl){
 owners.set(root,control)
 return ()=>{if(owners.get(root)===control)owners.delete(root)}
}
/** Refuse to replace an existing local answer draft or a transitioning/duplicate field. */
export function cleanSetupInput(root:Pick<HTMLElement,'querySelectorAll'>,initial:string) {
 const fields=[...root.querySelectorAll<HTMLInputElement>('input')]
 return fields.length===1&&!fields[0]!.disabled&&fields[0]!.value===initial
}
const sole=(view:UiDriveObservation)=>view.visible&&!view.surface&&view.overlay==='setup'&&view.overlayStack?.length===1&&view.overlayStack[0]==='setup'
export function openSetupControls(action:SetupControlsAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean){
 if(!mayAct()||!sole(before))return
 const rootOf=()=>{const roots=page.querySelectorAll<HTMLElement>('[data-ui-drive-overlay="setup"]');return roots.length===1?roots[0]:undefined}
 const root=rootOf();if(!root||!present(root))return
 if('step' in action&&action.step!==undefined&&root.getAttribute('data-setup-step')!==action.step)return
 if('line' in action&&root.getAttribute('data-setup-line')!==String(action.line))return
 const owner=owners.get(root)
 const current=()=>mayAct()&&root.isConnected&&rootOf()===root&&present(root)&&owners.has(root)
 if(!owner||!current())return
 const landing=owner(action,current)
 if(!landing)return
 return (next:UiDriveObservation)=>sole(next)&&current()?landing():undefined
}
