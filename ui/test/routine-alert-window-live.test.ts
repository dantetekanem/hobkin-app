import { expect, test } from 'bun:test'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import { useRoutines } from '../src/features/routines/store.ts'
import { useActionItems } from '../src/features/actions/store.ts'
import { useSettings } from '../src/features/settings/store.ts'
import { useNoticePermission } from '../src/features/notifications/permission.ts'
import { driveAlerts } from '../src/features/routine-alerts/window.ts'
import { setRoutineAlertApproval,setRoutineAlertChime } from '../src/features/routine-alerts/preferences.ts'

/** No host/socket, routine, model, Mac permission or notification adapter: only fixture snapshots and local stores. */
test('the mounted alert adapter reads exact current and expired occurrences plus independent local/OS choices',async()=>{
  const saved=[hostStore.getState(),useRoutines.getState(),useActionItems.getState(),useSettings.getState(),useNoticePermission.getState()] as const
  const values=new Map<string,string>();let writes=0
  const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{writes++;values.set(key,value)}}
  const descriptor=Object.getOwnPropertyDescriptor(globalThis,'window')
  Object.defineProperty(globalThis,'window',{configurable:true,value:Object.assign(new EventTarget(),{localStorage:storage})})
  try {
    const routine={id:'fixture-routine',title:'Fixture',enabled:true,cadence:'daily',at:'09:30',timezone:'UTC',harness:'pi',model:null,effort:'medium',cwd:'/fixture',context:[],path:'/fixture/routines/fixture.md',prompt:'Inert fixture'}
    const other={...routine,id:'fixture-off',enabled:false}
    const expired={...routine,id:'fixture-expired'}
    const home='/fixture-alert-window'
    const owner={state:'live' as const,limits:{images:4,imageBytes:1024}}
    hostStore.setState({...initialHostState,home,owner,link:'open',snapshotReady:true,snapshot:{connection:'connected'}},true)
    setRoutineAlertApproval(home,routine.id,true)
    setRoutineAlertChime(home,routine.id,true)
    const at=Date.now()
    const signal={routineId:routine.id,runId:'fixture-run',blockId:'fixture-block',driftId:'fixture-drift',title:'Fixture check',body:'Still?',at}
    const stale={...signal,routineId:expired.id,runId:'expired-run',at:at-31*60_000}
    hostStore.setState({snapshot:{connection:'connected',schedules:[routine,other,expired],routineAlerts:[signal,stale]},question:{id:'fixture-question',revision:'fixture-revision',from:'Fixture',question:'Fixture question?',choices:[{value:'yes',label:'Yes'}],other:false,askedAt:at,expiresAt:null}})
    useNoticePermission.setState({state:'denied'})
    useSettings.setState({sound:true,soundQuietHours:{enabled:true,start:'00:00',end:'00:00'}})
    const before=writes
    const status=await driveAlerts({kind:'alerts',op:'status'})
    const list=await driveAlerts({kind:'alerts',op:'list'})
    expect(status.permission).toBe('denied')
    expect(status.quietHours).toEqual({enabled:true,start:'00:00',end:'00:00',suppressingChime:false})
    expect(status.routines).toContainEqual({routineId:routine.id,enabled:true,approvedAt:expect.any(Number),chime:true})
    expect(status.routines).toContainEqual({routineId:other.id,enabled:false,approvedAt:null,chime:false})
    expect(status.rows).toContainEqual(expect.objectContaining({routineId:routine.id,runId:signal.runId,state:'not-offered',responses:[]}))
    expect(status.rows).toContainEqual(expect.objectContaining({routineId:expired.id,runId:stale.runId,state:'expired',responses:[]}))
    expect(status.rows).toContainEqual(expect.objectContaining({kind:'question',needId:'fixture-question',destination:{to:'question'}}))
    expect(list.rows).toEqual(status.rows)
    expect(writes).toBe(before)
    hostStore.setState({link:'lost'})
    await expect(driveAlerts({kind:'alerts',op:'list'})).rejects.toThrow()
  } finally {
    hostStore.setState(saved[0],true);useRoutines.setState(saved[1],true);useActionItems.setState(saved[2],true);useSettings.setState(saved[3],true);useNoticePermission.setState(saved[4],true)
    if(descriptor)Object.defineProperty(globalThis,'window',descriptor);else Reflect.deleteProperty(globalThis,'window')
  }
})
