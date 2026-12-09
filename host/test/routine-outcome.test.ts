import { test } from 'node:test'
import assert from 'node:assert/strict'
import { routineHandlers } from '../src/routines.ts'

const id='fixture', run='once:'+'a'.repeat(64), other='once:'+'b'.repeat(64), definition='c'.repeat(64)

test('native Run adds only proof from its own admitted exact runtime record',async()=>{
  let calls=0, refreshes=0, reads=0, status='running', replay=false
  const matching={id:run,kind:'background',scheduleId:id,trigger:'manual',definition,prompt:'omit me'}
  let record:unknown=matching
  const handlers=routineHandlers({home:()=>'/fixture',app:()=>({
    runner:{async trigger(routineId:string, requestId:string){calls++;assert.equal(routineId,id);assert.match(requestId,/^client:/);return {id:run,status,replay}}},
    runtime:{directory:'/fixture',async document(){reads++;return {runs:{[run]:record,[other]:{...matching,id:other}}}}},
    async refresh(){refreshes++},
  })})
  const nativeRun=handlers['routine.run']!
  assert.deepEqual(await nativeRun({id}),{run,definition,admission:'running'})
  record={...matching,scheduleId:'replacement'}
  assert.deepEqual(await nativeRun({id}),{run})
  record=undefined
  assert.deepEqual(await nativeRun({id}),{run},'never fall back to another routine run')
  record=matching; status='queued'
  assert.deepEqual(await nativeRun({id}),{run},'queued response is not admission proof')
  status='running'; replay=true
  assert.deepEqual(await nativeRun({id}),{run},'replayed request is not a new admission')
  assert.equal(calls,5);assert.equal(refreshes,5);assert.equal(reads,3)
})
