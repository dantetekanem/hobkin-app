import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, symlinkSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import { autoresearchScope } from '#shared/protocol/autoresearch.ts'
import { autoresearchHandlers } from '../src/autoresearch.ts'

const id = 'deadbeef'
function summary(cwd: string): HobkinSummary {
  return { id, title: 'Twin', cwd, engine:{kind:'tier',tier:'high'}, mode:'autoresearch', state:'waiting', turns:1, run:null, last:null, waiting:{since:'2026-01-01',seen:false}, createdAt:'2026-01-01' }
}
test('scoped dashboard read refuses another checkout, replaced identity and stale turn; activation comes from exact conversation', async t => {
  const home = mkdtempSync(join(tmpdir(),'experiment-scope-'))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  const cwd = join(home,'checkout'), elsewhere = join(home,'other'), data = join(home,'data')
  for (const dir of [cwd, elsewhere]) mkdirSync(join(dir,'.auto'),{recursive:true})
  mkdirSync(join(data,'hobkins'),{recursive:true})
  writeFileSync(join(cwd,'.auto','log.jsonl'),'{"run":1,"metric":0,"status":"keep"}\n{"run":2,"status":"crash"}\n')
  writeFileSync(join(elsewhere,'.auto','log.jsonl'),'{"run":1,"metric":99,"status":"keep"}\n')
  const activation = (active: boolean, paused: boolean) => JSON.stringify({type:'custom',customType:'pi-autoresearch.activation',data:{workDir:cwd,active,paused}})+'\n'
  const conversation = join(data,'hobkins',`${id}.jsonl`)
  writeFileSync(conversation,activation(false,true))
  let row=summary(cwd), replaceAtRead=false, count=0
  let other: HobkinSummary | undefined
  const runtime={read:async()=>{count++;if(replaceAtRead&&count===2)row={...row,createdAt:'replacement'};return {hobkin:row,turns:[]}}}
  const handlers=autoresearchHandlers({app:()=>({hobkins:runtime as never,snapshot:{hobkins:other?[row,other]:[row]}}),data:()=>data,home})
  const read=handlers['autoresearch.read']!, scope=autoresearchScope(row)
  const reply=await read({id,scope})
  assert.equal(reply?.phase,'paused')
  assert.deepEqual(reply?.log?.runs.map(r=>r.metric),[0,null])
  writeFileSync(conversation,activation(true,false))
  assert.equal((await read({id,scope}))?.phase,'on','fresh activation does not reuse previous cached phase')
  row={...row,title:'Twinned',createdAt:'replacement'}
  await assert.rejects(Promise.resolve(read({id,scope})),/changed/)
  row=summary(cwd); row={...row,turns:2}
  await assert.rejects(Promise.resolve(read({id,scope})),/changed/)
  row=summary(cwd); count=0; replaceAtRead=true
  await assert.rejects(Promise.resolve(read({id,scope})),/changed while reading/)
  row=summary(cwd); replaceAtRead=false
  other={...row,id:'ffffffff'}
  await assert.rejects(Promise.resolve(read({id,scope})),/shares this checkout/)
  other=undefined
  writeFileSync(join(cwd,'.auto','config.json'),JSON.stringify({workingDir:elsewhere}))
  await assert.rejects(Promise.resolve(read({id,scope})),/differs/)
  rmSync(join(cwd,'.auto','config.json')); rmSync(join(cwd,'.auto','log.jsonl'))
  symlinkSync(join(elsewhere,'.auto','log.jsonl'),join(cwd,'.auto','log.jsonl'))
  await assert.rejects(Promise.resolve(read({id,scope})),/outside/)
})
