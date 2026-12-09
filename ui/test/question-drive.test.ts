import { expect, test } from 'bun:test'
import { driveQuestionWindow, mountQuestionDrive, orderedReply } from '../src/features/questions/drive.ts'
import type { PendingQuestion } from '#shared/protocol/question.ts'

const steps = [{question:'one',choices:[{value:'b',label:'B'},{value:'a',label:'A'}],multiple:true,other:true},{question:'two',choices:[{value:'a',label:'A'},{value:'b',label:'B'}],other:true}]
test('native owner and full ordered set are checked; replacement refuses staging and handoff',()=>{
  let pending:PendingQuestion = {id:'same',revision:'first',from:'fixture',question:'one',choices:steps[0]!.choices,other:true,askedAt:1,expiresAt:null,steps}
  let applied=0
  let given:import('#shared/protocol/question.ts').StepReply[]=[]
  const stop=mountQuestionDrive({revision:'first',current:()=>pending,apply:action=>{
    if(action.op==='answer') { applied++; given=action.answers }
    else if(action.op!=='current') return null
    return {op:action.op,id:pending.id,revision:pending.revision!,from:pending.from,state:'review',at:2,steps,given}
  }})
  const action={kind:'question-window',op:'answer',id:'same',revision:'first',answers:[{values:['b','a'],typed:'own'},{value:'a'}]} as const
  expect(orderedReply(steps[0]!.choices,{values:['b','a']})).toBe(true)
  expect(orderedReply(steps[0]!.choices,{values:['a','b']})).toBe(false)
  const signal=new AbortController().signal
  expect(driveQuestionWindow({...action,answers:[{values:['b','a'],typed:'own'},{value:'a'}]},signal)?.given).toEqual([{values:['b','a'],typed:'own'},{value:'a'}])
  pending={...pending,revision:'second'}
  expect(driveQuestionWindow({kind:'question-window',op:'defer',id:'same',revision:'first'},signal)).toBeUndefined()
  expect(applied).toBe(1)
  stop()
})

import { createStore } from 'zustand/vanilla'
import { connectQuestions } from '../src/features/questions/bridge.ts'
import { useQuestions } from '../src/features/questions/store.ts'
import { emptyQueue } from '../src/features/questions/queue.ts'
import { markNativeQuestionTerminal } from '../src/features/questions/drive.ts'

test('host receipt follows guarded native gesture, exact answer set and Later, not idle removal', async () => {
  useQuestions.setState({queue:emptyQueue})
  const host = createStore<{question:PendingQuestion|null}>(()=>({question:null}))
  const sent:unknown[]=[]
  const stop=connectQuestions({host,sheet:useQuestions,answer:async(id,reply,revision)=>{
    sent.push({id,reply,revision});host.setState({question:null})
  },defer:async(id,revision)=>{sent.push({id,revision});host.setState({question:null})}})
  const pending:PendingQuestion={id:'again',revision:'first',from:'fixture',question:'one',choices:steps[0]!.choices,other:true,askedAt:1,expiresAt:null,steps}
  const request=(revision:string)=>({kind:'question-window',op:'receipt',id:'again',revision} as const)
  const signal=new AbortController().signal
  host.setState({question:pending})
  const replies=[{values:['b','a'],typed:'own'},{value:'a'}]
  expect(driveQuestionWindow(request('first'),signal)).toBeUndefined()
  expect(sent).toEqual([])
  markNativeQuestionTerminal('first','answered') // scripted fixture gesture, no UI/model/host runs
  useQuestions.getState().answer('again',{answers:replies})
  await Promise.resolve()
  expect(driveQuestionWindow(request('first'),signal)?.given).toEqual(replies)
  expect(sent).toEqual([{id:'again',reply:{answers:replies},revision:'first'}])
  host.setState({question:{...pending,revision:'second'}})
  expect(driveQuestionWindow(request('first'),signal)).toBeUndefined()
  markNativeQuestionTerminal('second','deferred')
  useQuestions.getState().defer('again')
  await Promise.resolve()
  expect(driveQuestionWindow(request('second'),signal)?.state).toBe('deferred')
  host.setState({question:{...pending,revision:'third'}})
  useQuestions.getState().tick(30_000,false)
  await Promise.resolve()
  expect(driveQuestionWindow(request('third'),signal)).toBeUndefined()
  stop()
})
