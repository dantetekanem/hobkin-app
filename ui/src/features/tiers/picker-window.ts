import { isModelPickerAction, type ModelPickerAction, type ModelPickerReceipt } from 'hobkin/src/cli/model-picker-window-contract.mjs'
import type { UiDriveObservation } from '@/app/ui-drive.ts'

export type PickerState = Omit<ModelPickerReceipt, 'op'|'effect'|'model'|'chosenTarget'>
export function checkedPickerAction(action:ModelPickerAction,state:PickerState) {
  if (!isModelPickerAction(action)) return false
  if (action.op==='status') return true
  if (action.draft!==state.draft || action.revision!==state.revision || action.generation!==state.generation) return false
  if (action.op==='cancel') return state.target===null
  if (action.op==='target') return state.target===null
  if (action.target!==state.target) return false
  if(action.op==='search'&&action.search===state.search || action.op==='highlight'&&action.model===state.highlight)return false
  return action.op!=='highlight'&&action.op!=='choose' || state.options.filter(model=>model===action.model).length===1
}
export interface PickerOwner {
  state:()=>PickerState|null
  act:(action:ModelPickerAction)=>void
}
const owners=new WeakMap<HTMLElement,PickerOwner>()
export function bindModelPicker(root:HTMLElement,owner:PickerOwner){owners.set(root,owner);return ()=>{if(owners.get(root)===owner)owners.delete(root)}}
const sole=(view:UiDriveObservation)=>view.visible&&!view.surface&&view.overlay==='dialog'&&view.overlayStack?.length===1&&view.overlayStack[0]==='dialog'
export function openModelPicker(action:ModelPickerAction,before:UiDriveObservation,page:Document,present:(n:HTMLElement)=>boolean,mayAct:()=>boolean){
  if(!mayAct()||!sole(before))return
  const roots=()=>page.querySelectorAll<HTMLElement>('[data-ui-tiers-picker]')
  const list=roots(),root=list.length===1?list[0]:undefined
  if(!root||!present(root))return
  const owner=owners.get(root),state=owner?.state()
  const current=()=>mayAct()&&root.isConnected&&roots().length===1&&roots()[0]===root&&present(root)&&owners.get(root)===owner
  if(!owner||!state||!current()||!checkedPickerAction(action,state))return
  if(action.op!=='status')owner.act(action)
  return (next:UiDriveObservation):ModelPickerReceipt|undefined=>{
    if(!mayAct())return
    if(action.op==='cancel')return !root.isConnected&&next.visible&&next.overlay===null&&!next.overlayStack?.length&&!next.surface?{...state,revision:state.revision+1,op:'cancel',effect:'discarded'}:undefined
    if(!sole(next)||!current())return
    const after=owner.state()
    if(!after||after.draft!==state.draft||after.generation!==state.generation)return
    if(action.op!=='status' && JSON.stringify(after.saved)!==JSON.stringify(state.saved))return
    if(action.op==='status')return {...after,op:action.op,effect:'inspected'}
    if(after.revision!==state.revision+1)return
    const draftUnchanged=JSON.stringify(after.values)===JSON.stringify(state.values)
    if(action.op==='target'&&after.target===action.target&&draftUnchanged)return {...after,op:action.op,effect:'opened'}
    if(action.op==='search'&&after.target===action.target&&after.search===action.search&&draftUnchanged)return {...after,op:action.op,effect:'filtered'}
    if(action.op==='highlight'&&after.target===action.target&&after.highlight===action.model&&draftUnchanged)return {...after,op:action.op,effect:'highlighted'}
    if(action.op==='choose'&&after.target===null&&after.values[action.target].model===action.model)return {...after,op:action.op,model:action.model,chosenTarget:action.target,effect:'drafted'}
    if(action.op==='back'&&after.target===null&&draftUnchanged)return {...after,op:action.op,effect:'back'}
  }
}
