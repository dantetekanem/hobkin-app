import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useRoutines } from '@/features/routines/store.ts'
import type { RoutineExactAction, RoutineExactReceipt, RoutineMarkRef } from 'hobkin/src/cli/routine-exact-contract.mjs'
import type { UiDriveObservation } from './ui-drive.ts'

/** Closed passive-navigation entitlement, scoped to a mounted socket/controller. */
export function mountedRoutineExact(drawn:(node:Element|null|undefined)=>node is HTMLElement, reachable:(node:HTMLElement)=>boolean, takeover:()=>number, now=Date.now) {
  type Target = {node:HTMLElement; disclosure:HTMLDetailsElement; type:'warm'; key:null}|{node:HTMLElement;type:'sky'|'timeline';key:string}
  const eligible=(node:HTMLElement)=>drawn(node)&&reachable(node)&&!node.matches(':disabled,[aria-disabled=true],[aria-busy=true],[data-disabled]')
  const hostIdentity=()=>hostStore.getState()
  const routineState=()=>useRoutines.getState()
  let session: {id:string; owner:HTMLElement; selection:string|null; host:ReturnType<typeof hostIdentity>; state:ReturnType<typeof routineState>; intent:number; until:number; refs:Map<string,Target>}|undefined
  const safe=(next:UiDriveObservation)=>next.visible && next.routeKey==='routines' && next.screen==='routines' && !next.overlay && !next.overlayStack?.length && !next.surface
  const verify=(next:UiDriveObservation)=>{
    if(!session)return
    const current=hostIdentity(), state=routineState(), s=session
    if(!safe(next)||next.owner!==s.owner||next.selection!==s.selection||takeover()!==s.intent||now()>=s.until||!isLive(current)||current.owner!==s.host.owner||current.home!==s.host.home||current.epoch!==s.host.epoch||current.snapshot!==s.host.snapshot||state.data!==s.state.data||state.navigation!==s.state.navigation||state.openId!==s.state.openId||state.view!==s.state.view||state.sample||state.deletion||state.pending[s.id]||[...s.refs.values()].some(t=>!s.owner.contains(t.node)))session=undefined
  }
  const targets=(owner:HTMLElement,id:string,warm:boolean):Target[]=>{
    if(warm){
      const roots=[...owner.querySelectorAll<HTMLElement>('[data-routine-drive-detail]')].filter(n=>n.dataset.routineDriveDetail===id&&drawn(n))
      if(roots.length!==1||roots[0]!.dataset.routineDriveLoaded!=='true')return []
      return [...roots[0]!.querySelectorAll<HTMLElement>('summary[data-routine-exact-warm=true]')].filter(n=>n.parentElement?.tagName==='DETAILS'&&eligible(n)).map(node=>({node,disclosure:node.parentElement as HTMLDetailsElement,type:'warm',key:null}))
    }
    return [...owner.querySelectorAll<HTMLElement>('button[data-routine-exact-sky],button[data-routine-exact-timeline]')].flatMap(node=>{
      const sky=node.dataset.routineExactSky,timeline=node.dataset.routineExactTimeline,key=sky??timeline
      if(!key||!/^[-A-Za-z0-9._:+]{1,220}$/.test(key)||node.dataset.routineDriveId!==id||!eligible(node)||timeline&&routineState().view!=='week')return []
      return [{node,type:sky?'sky':'timeline',key} as Target]
    })
  }
  const distinct=(all:Target[])=>new Set(all.map(t=>`${t.type}:${t.key}`)).size===all.length
  const open=(action:RoutineExactAction,before:UiDriveObservation,mayAct:()=>boolean)=>{
    verify(before)
    const {id}=action, host=hostIdentity(),state=routineState(),owner=before.owner as HTMLElement
    const warm=action.op!=='marks'&&action.op!=='pick-mark', discovery=action.op==='marks'||action.op==='warm-disclosure'
    const selection=warm?`routines:${id}`:null
    const rows=Array.isArray(host.snapshot.schedules)?host.snapshot.schedules.filter(r=>r?.id===id):[], routines=state.data.routines.filter(r=>r.id===id)
    if(!safe(before)||!owner?.querySelectorAll||!owner.ownerDocument.hasFocus()||!mayAct()||!isLive(host)||!host.snapshotReady||host.snapshot.connection!=='connected'||state.sample||rows?.length!==1||routines.length!==1||rows[0]!==routines[0]||state.openId!==(warm?id:null)||before.selection!==selection||state.deletion||state.pending[id])return
    if(discovery){
      session=undefined
      const all=targets(owner,id,warm)
      if(!all.length||all.length>120||!distinct(all)||warm&&all.length!==1)return
      const refs=new Map(all.map(t=>[crypto.randomUUID(),t]))
      session={id,owner,selection,host,state,intent:takeover(),until:now()+30_000,refs}
      const receipt:RoutineExactReceipt=warm?{id,op:'warm-disclosure',ref:[...refs.keys()][0]!,open:(all[0]!.node.parentElement as HTMLDetailsElement).open}:{id,op:'marks',marks:[...refs].map(([ref,t])=>({ref,type:t.type,key:t.key} as RoutineMarkRef))}
      return (next:UiDriveObservation)=>{verify(next);return session&&mayAct()?receipt:'unavailable' as const}
    }
    if(!('ref'in action)||session?.id!==id||session.owner!==owner)return
    const token=action.ref,target=session.refs.get(token), grant=session
    if(!target||warm!==(target.type==='warm')||target.type==='warm'&&target.node.parentElement!==target.disclosure)return
    const all=targets(owner,id,warm)
    if(warm&&all.length!==1||!distinct(all)||all.filter(t=>t.type===target.type&&t.key===target.key&&t.node===target.node).length!==1)return
    if(target.type==='warm'){
      const details=target.disclosure
      return (next:UiDriveObservation):RoutineExactReceipt|'unavailable'=>{
        verify(next)
        if(session!==grant||!mayAct()||!eligible(target.node)||target.node.parentElement!==details||targets(owner,id,true).length!==1)return 'unavailable'
        target.node.focus({preventScroll:true})
        if(!mayAct()||!eligible(target.node)||!target.node.ownerDocument.hasFocus()||target.node.ownerDocument.activeElement!==target.node)return 'unavailable'
        const desired=action.op==='expand-warm'
        if(details.open!==desired)target.node.click()
        return details.open===desired?{id,op:desired?'expand-warm':'collapse-warm',ref:token,open:details.open}:'unavailable'
      }
    }
    let clicked=false
    return (next:UiDriveObservation):RoutineExactReceipt|'pending'|'unavailable'=>{
      if(!mayAct()||!safe(next)||next.owner!==owner)return 'unavailable'
      if(!clicked){
        verify(next)
        if(session!==grant||!eligible(target.node)||!distinct(targets(owner,id,false))||!targets(owner,id,false).some(t=>t.node===target.node&&t.type===target.type&&t.key===target.key))return 'unavailable'
        session=undefined
        clicked=true
        target.node.click() // Only the exact entitled native passive navigation button.
        return 'pending'
      }
      const current=routineState(),live=hostIdentity()
      if(live.owner!==host.owner||live.epoch!==host.epoch||live.home!==host.home||live.snapshot!==host.snapshot||current.navigation!==state.navigation+1||current.openId!==id||current.data!==state.data||current.view!==state.view)return 'unavailable'
      if(target.type==='sky'?current.openMark!==target.key:current.openFrom!==`entry-${target.key}`)return 'unavailable'
      if(next.selection!==`routines:${id}`)return 'pending'
      const roots=[...owner.querySelectorAll<HTMLElement>('[data-routine-drive-detail]')].filter(n=>n.dataset.routineDriveDetail===id&&drawn(n))
      return roots.length===1?{id,op:'pick-mark',ref:token,key:target.key,type:target.type}:'pending'
    }
  }
  return {open,verify,hasReference:()=>!!session,reset:()=>{session=undefined}}
}
