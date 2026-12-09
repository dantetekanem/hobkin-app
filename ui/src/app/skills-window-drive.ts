import type { SkillsDriveAction, SkillsDriveReceipt } from 'hobkin/src/cli/skills-drive-contract.mjs'
import type { SkillEntry } from '#shared/pi-resources/wire.ts'
import { canToggle, mountedSkillDetail, mountedSkills } from '@/features/skills/drive-binding.ts'
import { matching } from '@/features/skills/groups.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useView } from './view-store.ts'

const wait = () => new Promise<void>(resolve => setTimeout(resolve, 24))
const compact = (entry: SkillEntry): (SkillEntry & {version:string}) | undefined => {
  if (!entry.version) return
  return {...entry,version:entry.version,name:entry.name.slice(0,256),description:entry.description.slice(0,2048),problem:entry.problem?.slice(0,2048)??null}
}
/** Window-owned navigation and attestation only. State writes and agent requests require a human's native click. */
export async function dispatchSkillsDrive(action:SkillsDriveAction, mayAct:()=>boolean, shown:(screen:string,root?:HTMLElement)=>boolean):Promise<SkillsDriveReceipt|undefined> {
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
    if(current.selection&&(action.op!=='show'||current.selection.path!==action.path||current.selection.confirm||current.selection.ask))return // protect an existing human draft or toggle handoff
    if(action.op==='refresh'){
      await current.refresh()
      if(!valid())return
    }
    const query=action.op==='search'?action.query:''
    current.filter(query)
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
    const query=action.op==='search'?action.query:null
    const selected='path' in action?action.path:null
    if(current.query!==(query??'')&&action.op!=='close'||(current.selection?.path??null)!==selected){await wait();continue}
    const rows=selected?current.live.skills.filter(s=>s.path===selected):matching(current.live.skills,query??current.query)
    const entries:SkillsDriveReceipt['entries']=[]
    let size=0
    for(const item of rows){const entry=compact(item);if(!entry)return;size+=JSON.stringify(entry).length*3;if(size>32000||entries.length===100)break;entries.push(entry)}
    let file:SkillsDriveReceipt['file']=null
    let status:SkillsDriveReceipt['status']='observed'
    if(selected){
      if(entries.length!==1)return
      const detail=mountedSkillDetail()
      if(!detail||detail.path!==selected||!detail.root.isConnected||!root.contains(detail.root)||!shown('skills',detail.root)){await wait();continue}
      if(action.op==='show'){
        if(!detail.file){await wait();continue}
        file={...detail.file,name:detail.file.name.slice(0,256),description:detail.file.description.slice(0,2048),body:detail.file.body.slice(0,8192),cut:detail.file.cut||detail.file.body.length>8192}
      }else if(action.op==='ask'){
        if(!detail.ask||!detail.ready()){await wait();continue}
        status='unsent'
      }else if(action.op==='enable'||action.op==='disable'){
        if(detail.confirm!==action.op||current.selection?.version!==action.version||entries[0]?.version!==action.version)return
        if(!detail.ready()){await wait();continue}
        status='awaiting-user'
      }
    }else if(action.op==='close'&&mountedSkillDetail()?.root.isConnected){await wait();continue}
    if(!valid())return
    return {op:action.op,query,selected,entries,more:rows.length>entries.length,file,status,reloadRequired:status==='awaiting-user',persisted:false,settings:current.live.settings,readAt:current.live.readAt,problems:current.live.problems.slice(0,10).map(problem=>problem.slice(0,512))}
  }
}
