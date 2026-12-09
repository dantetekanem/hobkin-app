import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createMemoryStore, type MemorySend } from '../src/features/memory/store.ts'
import { createMemoryActions } from '../src/features/memory/actions.ts'

const original={name:'example-fact',kind:'user',description:'Synthetic fact',version:'v1',unconfirmed:true}

test('a row event captured from an older render cannot apply Keep, privacy, Forget or edit to its replacement',async()=>{
  const sent:string[]=[]
  const send:MemorySend=async(command)=>{sent.push(command);return {memories:[{...original,version:'v2'}]}}
  const store=createMemoryStore({send}),actions=createMemoryActions(store,send)
  await store.read()
  await actions.keep(original.name,'v1')
  await actions.setPrivate(original.name,true,'v1')
  await actions.forget(original.name,'v1')
  store.edit(original.name,'v1')
  assert.deepEqual(sent,['memory.list'])
  assert.deepEqual(store.getState().drafts,{})
})

test('a result from the previous home cannot repopulate the new home with its private memory',async()=>{
  let finish:(value:unknown)=>void=()=>{}
  const send:MemorySend=async(command)=>command==='memory.save'?new Promise(resolve=>{finish=resolve}):{memories:[]}
  const store=createMemoryStore({send}),actions=createMemoryActions(store,send)
  store.add('user')
  store.change('+new',{description:'Old owner synthetic fact',private:true})
  const saving=actions.save('+new')
  store.hostChanged()
  await store.read()
  finish({saved:true,memory:{...original,private:true},change:'old-owner'})
  await saving
  assert.deepEqual(store.getState().list?.memories,[])
  assert.deepEqual(store.getState().saved,{})
  assert.deepEqual(store.getState().drafts,{})
})

test('an Undo click from an older receipt does not undo the later save',async()=>{
  const sent:object[]=[]
  const send:MemorySend=async(command,args)=>{sent.push({command,args});return {ok:true}}
  const store=createMemoryStore({send}),actions=createMemoryActions(store,send)
  store.setState({saved:{[original.name]:'newer-save'}})
  await actions.undoSave(original.name,'older-save')
  assert.deepEqual(sent,[])
  await actions.undoSave(original.name,'newer-save')
  assert.deepEqual(sent[0],{command:'memory.undo',args:{change:'newer-save'}})
})
