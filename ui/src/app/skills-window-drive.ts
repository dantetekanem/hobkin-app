import type { SkillsDriveAction, SkillsDriveReceipt } from 'hobkin/src/cli/skills-drive-contract.mjs'
import { isCatalogRead } from 'hobkin/src/cli/catalog-read.mjs'
import { canToggle, mountedSkillDetail, mountedSkills } from '@/features/skills/drive-binding.ts'
import { skillReceipt } from '@/features/skills/catalog.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'

const wait = () => new Promise<void>(resolve => setTimeout(resolve, 24))
/** Window-owned navigation and attestation only. State writes and agent requests require a human's native click. */
export async function dispatchSkillsDrive(action:SkillsDriveAction, mayAct:()=>boolean, shown:(screen:string,root?:HTMLElement)=>boolean):Promise<SkillsDriveReceipt|undefined> {
  if(isCatalogRead(action))return
  const origin=hostStore.getState()
  if(!origin.home||!origin.snapshotReady||!isLive(origin)||origin.snapshot.connection!=='connected')return
  const valid=()=>{const now=hostStore.getState();return mayAct()&&now.home===origin.home&&now.owner===origin.owner&&now.epoch===origin.epoch&&isLive(now)&&now.snapshot.connection==='connected'}
  if(!valid())return
  if(useView.getState().screen!=='skills'){
    if(action.op==='close')return
    useView.getState().openScreen('skills')
    useView.getState().engageCanvas()
  }
  const mount=()=>{const m=mountedSkills();return valid()&&shown('skills',m?.root)&&useView.getState().screen==='skills'&&m?.home===origin.home&&m.epoch===origin.epoch&&m.root.isConnected?m:undefined}
  let current=mount()
  while(valid()&&(!current||!current.live)){await wait();current=mount()}
  if(!current||!valid()||!current.live||current.live.error)return
  const root=current.root
  const same=()=>{const m=mount();return m?.root===root?m:undefined}
  if(action.op==='close'){
    if(!current.selection||mountedSkillDetail()?.dirty?.())return
    current.select(null)
  }else{
    if(current.selection&&(action.op!=='open-detail'||current.selection.path!==action.path||current.selection.confirm||current.selection.ask))return // protect an existing human draft or toggle handoff
    current.filter('')
    if('path' in action){
      const entry=current.live.skills.find(s=>s.path===action.path)
      if(!entry||!entry.version)return
      const change=action.op==='enable'||action.op==='disable'
      if(change&&(!canToggle(entry)||entry.version!==action.version||entry.on===(action.op==='enable')))return
      if(!valid())return
      if(!current.selection)current.select({path:entry.path,ask:action.op==='ask',...(change?{confirm:action.op,version:entry.version}:{})})
    }
  }
  while(valid()){
    current=same()
    if(!current?.live||current.live.error||!current.live.settings||!current.live.readAt)return
    const selected='path' in action?action.path:null
    if(current.query!==''&&action.op!=='close'||(current.selection?.path??null)!==selected){await wait();continue}
    let file:SkillsDriveReceipt['file']=null
    if(selected){
      const detail=mountedSkillDetail()
      if(!detail||detail.path!==selected||!detail.root.isConnected||!root.contains(detail.root)||!shown('skills',detail.root)){await wait();continue}
      if(action.op==='open-detail'){
        if(!detail.file){await wait();continue}
        file=detail.file
      }else if(action.op==='ask'){
        if(!detail.ask||!detail.ready()){await wait();continue}
      }else if(action.op==='enable'||action.op==='disable'){
        if(detail.confirm!==action.op||current.selection?.version!==action.version||current.live.skills.find(skill=>skill.path===selected)?.version!==action.version)return
        if(!detail.ready()){await wait();continue}
      }
    }else if(action.op==='close'&&mountedSkillDetail()?.root.isConnected){await wait();continue}
    if(!valid())return
    return skillReceipt(action,current.live,file,current.query)
  }
}
