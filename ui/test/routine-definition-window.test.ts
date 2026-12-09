import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { test } from 'node:test'
import { brokenRoutineId, mountedRoutineDefinitionWindow } from '../src/app/routine-definition-window.ts'
import { useRoutines, routinesHost } from '../src/features/routines/store.ts'
import { askForNewRoutine, askForTemplate, askToFix, newRoutineSuggestion, repairSuggestion, templateSuggestion, watchRoutineSuggestion } from '../src/features/routines/ask.ts'
import { useChat } from '../src/features/chat/chat-store.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState } from '../src/lib/host/state.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import type { RoutineTemplate } from '../src/features/routines/types.ts'

const routine = { id:'fixture',title:'Fixture',enabled:false,cadence:'daily',at:'12:00',timezone:'UTC',effort:'medium',harness:'pi',model:null,cwd:'/fixture',path:'/fixture/routines/daily/fixture.md',prompt:'Fixture only',context:[],expectedDefinition:'a'.repeat(64) }
const template: RoutineTemplate = {id:'exact-template',title:'Shared title',version:3,source:'yours',summary:'Fixture template',recurrence:'daily',goals:[],needs:[],fits:'A fixture',effort:'medium',asks:null}
const open = mountedRoutineDefinitionWindow((node):node is HTMLElement => !!node)

function standIn(t: {after(fn:()=>void):void}) {
  const previousChat = useChat.getState().draft.text
  const previousRun = routinesHost.run, previousTemplates = routinesHost.templates
  routinesHost.templates = (async () => ({templates:[]})) as typeof routinesHost.templates
  routinesHost.run = (async () => { assert.fail('definition window must never send or delete') }) as never
  hostStore.setState({...initialHostState, home:'/fixture', link:'open', owner:{state:'live',limits:{images:4,imageBytes:1000000}}, snapshotReady:true, snapshot:{connection:'connected',schedules:[routine]}},true)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[routine]}}))
  useRoutines.getState().close()
  useRoutines.setState(({data}) => ({data:{...data,templates:[template]},sample:null}))
  const page = {activeElement:null as HTMLElement|null,querySelectorAll:()=>[input]}
  const input = {closest:()=>null,matches:()=>false}
  let control: HTMLElement | null = null
  const owner = {querySelectorAll:()=>control === null ? [] : [control]}
  const observation = (id: string|null): UiDriveObservation => ({screen:'routines',routeKey:'routines',owner,visible:true,focus:null,overlay:null,selection:id===null?null:`routines:${id}`,controls:[]})
  const show = (op: string, click:()=>void, words?:string, id?:string) => {
    const field = {closest:(selector:string) => selector === '[data-routine-delete-id]' ? {getAttribute:()=>routine.id} : null,matches:()=>false,dataset:{routineDefinitionId:id,routineDefinitionWords:words},ownerDocument:page,click,scrollIntoView(){},focus(){page.activeElement=this as unknown as HTMLElement}}
    control = field as unknown as HTMLElement
    owner.querySelectorAll = (selector?:string) => selector === `[data-routine-definition="${op}"]` ? [control!] : []
    return control
  }
  t.after(()=>{useRoutines.getState().close();hostStore.setState(initialHostState,true);routinesHost.run=previousRun;routinesHost.templates=previousTemplates;useChat.getState().change({type:'typed',text:previousChat})})
  return {observation,show,page}
}

test('broken IDs exactly equal the read-only diagnostic digest; duplicates, raw outsiders and directories cannot become repair targets', async () => {
  const relative = 'weekly/broken.md'
  const digest = 'broken:'+createHash('sha256').update(relative).digest('hex')
  assert.equal(await brokenRoutineId('/fixture',{path:`/fixture/routines/${relative}`,message:'invalid routine'}),digest)
  assert.equal(await brokenRoutineId('/fixture',{path:`/fixture/schedules/${relative}`,message:'invalid routine'}),digest)
  for(const error of [{path:`/fixture/routines/${relative}`,message:'duplicate routine id: fixture'},{path:'/different/routines/'+relative,message:'invalid'},{path:'/fixture/routines/weekly',message:'invalid directory'}]) assert.equal(await brokenRoutineId('/fixture',error),null)
})

test('native definition draft and template keep existing text and remain unsent', t => {
  const {show,observation}=standIn(t)
  useChat.getState().change({type:'typed',text:'Existing draft'})
  const stop = watchRoutineSuggestion(useChat,()=>{})
  t.after(stop)
  show('draft',askForNewRoutine)
  const draft=open({kind:'routine-definition',op:'draft'},observation(null),()=>true)!
  assert.equal(draft(observation(null)),'pending')
  assert.deepEqual(draft(observation(null)),{op:'draft',id:null,status:'unsent'})
  assert.equal(useChat.getState().draft.text,`Existing draft\n\n${newRoutineSuggestion}`)
  show('template',()=>askForTemplate(template),templateSuggestion(template),template.id)
  const take=open({kind:'routine-definition',op:'template',id:template.id},observation(null),()=>true)!
  assert.equal(take(observation(null)),'pending')
  assert.deepEqual(take(observation(null)),{op:'template',id:template.id,status:'unsent'})
  assert.ok(useChat.getState().draft.text.endsWith(templateSuggestion(template)))
  assert.equal(open({kind:'routine-definition',op:'template',id:'Shared title'},observation(null),()=>true), undefined)
})

test('delete confirms only by human handoff, cancels without commands, and rejects replacement', t => {
  const {show,observation,page}=standIn(t)
  const before = observation(routine.id)
  useRoutines.getState().open(routine.id,'fixture')
  show('delete',()=>{useRoutines.getState().askDelete(routine.id)})
  const stage=open({kind:'routine-definition',op:'delete',id:routine.id},before,()=>true)!
  assert.equal(stage(before),'pending')
  assert.deepEqual(stage(before),{op:'delete',id:routine.id,status:'confirmation-required'})
  const confirmControl=show('confirm',()=>assert.fail('CLI must never click final deletion'))
  const confirm=open({kind:'routine-definition',op:'confirm',id:routine.id},before,()=>true)!
  assert.deepEqual(confirm(before),{op:'confirm',id:routine.id,status:'human-handoff'})
  assert.equal(page.activeElement,confirmControl)
  show('cancel',useRoutines.getState().cancelDelete)
  const cancel=open({kind:'routine-definition',op:'cancel',id:routine.id},before,()=>true)!
  assert.equal(cancel(before),'pending')
  assert.deepEqual(cancel(before),{op:'cancel',id:routine.id,status:'cancelled'})
  assert.equal(useRoutines.getState().data.routines.length,1)
  show('delete',()=>assert.fail('replacement was not the requested definition'))
  const replacement=open({kind:'routine-definition',op:'delete',id:routine.id},before,()=>true)!
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,schedules:[{...routine,expectedDefinition:'b'.repeat(64)}]}}))
  assert.equal(replacement(before),'unavailable')
})


test('repair targets the unique native diagnostic and leaves an editable unsent suggestion', async t => {
  const {show,observation}=standIn(t)
  const error = {path:'/fixture/routines/daily/unreadable.md',message:'invalid header'}
  const id = (await brokenRoutineId('/fixture',error))!
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,errors:[error]}}))
  const stop = watchRoutineSuggestion(useChat,()=>{})
  t.after(stop)
  useChat.getState().change({type:'typed',text:''})
  const words = repairSuggestion('routines/daily/unreadable.md',error.message)
  show('repair',()=>askToFix('routines/daily/unreadable.md',error.message),words,error.path)
  const pending = open({kind:'routine-definition',op:'repair',id},observation(null),()=>true)!
  assert.equal(pending(observation(null)),'pending')
  // Wait for the digest's microtask, without dispatching any native action.
  await new Promise<void>(resolve=>setImmediate(resolve))
  assert.equal(pending(observation(null)),'pending')
  assert.deepEqual(pending(observation(null)),{op:'repair',id,status:'unsent'})
  assert.equal(useChat.getState().draft.text,words)
  hostStore.setState(({snapshot})=>({snapshot:{...snapshot,errors:[error,error]}}))
  const ambiguous = open({kind:'routine-definition',op:'repair',id},observation(null),()=>true)!
  await new Promise<void>(resolve=>setImmediate(resolve))
  assert.equal(ambiguous(observation(null)),'unavailable')
})
