import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { hobkinHandlers } from '../src/hobkins.ts'
import { runCommand } from '../src/commands.ts'
import { temporaryDirectory } from './support.ts'

test('native prepare is read-only; exact start rejects unavailable extension, goals and changed checkout', async t => {
  const base=realpathSync(temporaryDirectory(t)), home=join(base,'home'), root=join(base,'state'), cwd=join(base,'app')
  for(const dir of [home,root,cwd,join(root,'work')]) mkdirSync(dir)
  const git=(...args:string[])=>execFileSync('git',['-C',cwd,...args],{stdio:'ignore'})
  git('init'); git('-c','user.name=Fixture','-c','user.email=fixture@example.com','commit','--allow-empty','-m','base')
  const projects=join(root,'work','projects.jsonl')
  writeFileSync(projects,JSON.stringify({slug:'app',state:'chosen',path:cwd,kind:'code'})+'\n'+JSON.stringify({slug:'goal',state:'chosen',path:cwd,kind:'goal'})+'\n')
  const calls:unknown[]=[]; let missing:string|null=null
  const runtime={continueInProject:async()=>{throw Error('never called')},start:async(args:unknown)=>{calls.push(args);return {id:'a1b2c3d4',run:'fixture-run'}}}
  const handlers=hobkinHandlers({app:()=>({hobkins:runtime as never}),data:()=>root,home,claudeMissing:async()=>null,modelProblem:()=>null,autoresearchMissing:async()=>missing})
  const hooks={from:'window' as const,before:async()=>null,after:()=>{}}
  assert.equal((await runCommand(handlers,'hobkin.prepareAutoresearch',{project:'app'})).ok,false)
  assert.deepEqual(await runCommand(handlers,'hobkin.prepareAutoresearch',{},hooks),{ok:true,value:{cwd:'~',pin:null}})
  assert.equal((await runCommand(handlers,'hobkin.prepareAutoresearch',{project:'goal'},hooks)).ok,false)
  missing='pi-autoresearch is missing.'
  assert.deepEqual(await runCommand(handlers,'hobkin.prepareAutoresearch',{project:'app'},hooks),{ok:false,error:{code:'unavailable',message:`Autoresearch extension unavailable: ${missing}`}})
  missing=null
  const p=await runCommand(handlers,'hobkin.prepareAutoresearch',{project:'app'},hooks)
  assert.ok(p.ok)
  const target=p.value as {cwd:string;pin:string}
  assert.equal(target.cwd,cwd)
  assert.equal(calls.length,0)
  const args={cwd,mode:'autoresearch',engine:{kind:'tier',tier:'mid'},text:'Compare fixture timing.',autoresearchProject:{project:'app',pin:target.pin}}
  assert.equal((await runCommand(handlers,'hobkin.start',{...args,cwd:'~'},hooks)).ok,false)
  assert.equal((await runCommand(handlers,'hobkin.start',{...args,engine:{kind:'claude'}},hooks)).ok,false)
  assert.equal((await runCommand(handlers,'hobkin.start',args,hooks)).ok,true)
  assert.deepEqual(calls,[{cwd,mode:'autoresearch',engine:{kind:'tier',tier:'mid'},text:'Compare fixture timing.'}])
  git('-c','user.name=Fixture','-c','user.email=fixture@example.com','commit','--allow-empty','-m','changed')
  assert.equal((await runCommand(handlers,'hobkin.start',args,hooks)).ok,false)
  assert.equal(calls.length,1)
})
