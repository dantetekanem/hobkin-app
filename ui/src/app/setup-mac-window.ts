import type { SetupMacAction, SetupMacReceipt } from 'hobkin/src/cli/setup-mac-contract.mjs'
import type { SetupNeed } from '#shared/protocol/setup.ts'
import type { UiDriveObservation } from './ui-drive.ts'

interface SetupMacRecord { needs: SetupNeed[] | null; reading: boolean; busy: boolean; failed: boolean; opened?: ReadonlySet<string> }
const records = new WeakMap<HTMLElement, SetupMacRecord>()
/** A snapshot of the exact mounted review, not a call to setup.needs. */
export function bindSetupMacRecord(node: HTMLElement, record: SetupMacRecord) {
  records.set(node, record)
  return () => { if (records.get(node) === record) records.delete(node) }
}
const sole = (before: UiDriveObservation) => before.visible && !before.surface && before.overlay === 'setup' && before.overlayStack?.length === 1 && before.overlayStack[0] === 'setup'
const unique = (scope: ParentNode, selector: string, attr?: string, value?: string) => {
  const nodes=[...scope.querySelectorAll<HTMLElement>(selector)].filter(node=>attr===undefined||node.getAttribute(attr)===value)
  return nodes.length===1?nodes[0]:undefined
}
const rowControl = (need:SetupNeed): SetupMacReceipt['control'] => {
  switch (need.fix?.kind) {
    case 'command':return 'copy'
    case 'sign-in':return 'connect'
    case 'sign-in-program':return 'sign-in'
    case 'install':case 'install-package':case 'install-program':return 'install'
  }
}
/** Native bindings only. Recheck is the only click (the existing read button).
 * No command text, sign-in challenge, launcher contents or host path leaves the review. */
export function openSetupMac(action:SetupMacAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean) {
  if(!sole(before)||!mayAct())return
  const root=unique(page,'[data-ui-drive-overlay="setup"]')
  if(!root)return
  const mounted=()=>mayAct()&&root.isConnected&&unique(page,'[data-ui-drive-overlay="setup"]')===root
  const ready=(node:HTMLElement|undefined):node is HTMLElement=>!!node&&node.isConnected&&present(node)&&!node.matches(':disabled, [aria-disabled="true"]')
  const focus=(control:SetupMacReceipt['control'],find:()=>HTMLElement|undefined,effect:'focused'|'awaiting-human'='awaiting-human')=>{
    const node=find();if(!control||!mounted()||!ready(node))return
    node.focus({preventScroll:true})
    return (next:UiDriveObservation):SetupMacReceipt|undefined=>sole(next)&&mounted()&&ready(node)&&find()===node&&page.activeElement===node?{action,effect,control}:undefined
  }
  if(action.op==='launcher')return focus('launcher',()=>unique(root,'[data-setup-mac-launcher]'))
  if(action.op==='pi')return focus(action.control,()=>unique(root,'[data-setup-mac-pi-control]','data-setup-mac-pi-control',action.control))
  const review=unique(root,'[data-setup-mac-review]')
  if(!review||!present(review))return
  const current=()=>mounted()&&review.isConnected&&present(review)&&unique(root,'[data-setup-mac-review]')===review
  const read=()=>current()?records.get(review):undefined
  const look=()=>unique(review,'[data-setup-mac-control]','data-setup-mac-control','look-again')
  if(action.op==='focus')return focus('look-again',()=>current()?look():undefined,'focused')
  const start=read();if(!start||start.busy||start.reading||start.failed&&action.op!=='recheck')return
  if(action.op==='remedy'){
    if(!start.needs)return
    const need=start.needs.filter(row=>row.id===action.id)
    if(need.length!==1||need[0]!.found)return
    // The native installer is already open. Only the human can complete it; Look again is what the row asks for.
    if(start.opened?.has(action.id))return focus('look-again',()=>read()===start?look():undefined)
    const find=()=>{
      if(read()!==start)return
      return unique(review,'[data-setup-mac-remedy]','data-setup-mac-remedy',action.id)
    }
    const actual=find()?.getAttribute('data-setup-mac-control')
    // A failed program can offer its fallback Copy rather than its initial Install or Sign in button.
    const control=actual==='copy'&&['install-program','sign-in-program'].includes(need[0]!.fix?.kind??'')?'copy':rowControl(need[0]!)
    return actual===control?focus(control,find):undefined
  }
  if(action.op==='recheck'){
    const button=look();if(!ready(button)||!current())return
    button.click()
  }else if(action.op!=='inspect')return
  return (next:UiDriveObservation):SetupMacReceipt|undefined=>{
    if(!sole(next))return
    const now=read();if(!now||now.reading||now.busy||now.failed||!now.needs)return
    if(action.op==='recheck'?now.needs===start.needs:now!==start)return
    const rows=now.needs.map(({id,group,found,fix})=>({id,group,found,fix:fix?.kind??null}))
    return {action,effect:action.op==='recheck'?'measured':'recorded',rows}
  }
}
