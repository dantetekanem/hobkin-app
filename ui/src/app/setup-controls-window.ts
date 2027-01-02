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
function setupRoot(page: Document) {
  const roots = page.querySelectorAll<HTMLElement>('[data-ui-drive-overlay="setup"]')
  return roots.length === 1 ? roots[0] : undefined
}

/** Read the bound story owner, not just a DOM marker. No operation from the caller reaches it. */
export function mountedWelcome(page: Document, present: (root: HTMLElement) => boolean, current: () => boolean): boolean {
  const root = setupRoot(page)
  if (!root || root.getAttribute('data-setup-step') !== 'hello' || root.getAttribute('data-setup-line') !== '0') return false
  const owner = owners.get(root)
  const valid = () => current() && root.isConnected && setupRoot(page) === root && owners.get(root) === owner && present(root)
  if (!owner || !valid()) return false
  const receipt = owner({ kind: 'setup-controls-window', op: 'status' }, valid)?.()
  return receipt?.op === 'status' && receipt.step === 'hello' && receipt.line === 0 &&
    (receipt.effect === 'opening' || receipt.effect === 'inspected') && valid()
}

const sole=(view:UiDriveObservation)=>view.visible&&!view.surface&&view.overlay==='setup'&&view.overlayStack?.length===1&&view.overlayStack[0]==='setup'
export function openSetupControls(action:SetupControlsAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean){
 if(!mayAct()||!sole(before))return
 const rootOf=()=>setupRoot(page)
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
