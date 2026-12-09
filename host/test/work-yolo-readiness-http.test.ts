import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { execFile } from 'node:child_process'
import { mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { chooseProject, proposeProject, updateItem } from 'hobkin/src/cli/work/store.mjs'
import * as store from 'hobkin/src/cli/work/store.mjs'
import * as yoloRuntime from 'hobkin/src/cli/work/yolo.mjs'
const {writeMode}=store as unknown as {writeMode:(root:string,change:object)=>unknown}
const {recordReadiness}=yoloRuntime as unknown as {recordReadiness:(root:string,slug:string,parts:object)=>unknown}
import { inspectReadiness, admitReadiness } from '../../packages/hobkin/src/cli/work/yolo-readiness-access.mjs'
import { workYoloReadinessHttp } from '../src/work-yolo-readiness-http.ts'
import { temporaryDirectory } from './support.ts'

const entry=fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs',import.meta.url))
test('actual CLI readiness reads, previews and confirms one exact checkout; native queue admission only',async t=>{
  const root=temporaryDirectory(t),token='fixture-only-readiness-token',api=join(root,'api'),copy=join(root,'namesake')
  for(const path of [join(root,'client'),api,copy]) mkdirSync(path)
  proposeProject(root,{slug:'api',name:'Service',path:api,level:'important'});chooseProject(root,'api','important')
  proposeProject(root,{slug:'copy',name:'Service',path:copy,level:'important'});chooseProject(root,'copy','important')
  writeFileSync(join(root,'work','mode.json'),JSON.stringify({enabled:true,yolo:{on:false},machinesLook:false}))
  let head='a'.repeat(40),accepted=false,prompts=0,admissions=0,onConfirm=()=>{}
  const seat={home:root,dataRoot:root,epoch:'fixture',app:{}}
  const endpoint=workYoloReadinessHttp(token,()=>seat,async prompt=>{assert.ok(prompt.includes(api));assert.ok(prompt.includes(head));prompts++;onConfirm();return accepted},{inspect:inspectReadiness,head:async()=>({branch:'main',head}),admit:(root,project)=>{admissions++;return admitReadiness(root,project)}})
  const host=createServer((req,res)=>{if(!endpoint(req,res))res.writeHead(404).end()})
  await new Promise<void>(resolve=>host.listen(0,'127.0.0.1',resolve))
  t.after(()=>new Promise<void>(resolve=>host.close(()=>resolve())))
  writeFileSync(join(root,'client','host.json'),JSON.stringify({port:(host.address() as AddressInfo).port,token}),{mode:0o600})
  const run=(...words:string[])=>new Promise<{ok:boolean;stdout:string;stderr:string}>(resolve=>execFile(process.execPath,[entry,'work','yolo','readiness',...words,'--home',root],{cwd:root,timeout:15000,env:{HOME:root,HOBKIN_HOME:root,HOBKIN_TURN:'',PATH:process.env.PATH??''}},(err,stdout,stderr)=>resolve({ok:!err,stdout,stderr})))
  const success=async(...words:string[])=>{const result=await run(...words);assert.ok(result.ok,result.stderr);return JSON.parse(result.stdout)}
  const state=()=>inspectReadiness(root,'api')?.result
  assert.equal((await success('show','api')).status,'not-checked')
  assert.equal((await success('run','api','--preview')).head,head)
  const other=await success('run','copy','--preview');assert.equal(other.path,copy);assert.equal(other.project,'copy')
  assert.equal(state()?.item,null);assert.equal(prompts,0);assert.equal(admissions,0)
  assert.equal((await run('run','api')).ok,false);assert.equal(state()?.item,null)
  accepted=true;onConfirm=()=>{head='b'.repeat(40)}
  assert.equal((await run('run','api')).ok,false);assert.equal(admissions,0)
  onConfirm=()=>{renameSync(api,`${api}-old`);mkdirSync(api)}
  assert.equal((await run('run','api')).ok,false);assert.equal(admissions,0)
  onConfirm=()=>{}
  const admitted=await success('run','api');assert.equal(admitted.status,'admitted');assert.equal(admitted.head,head);assert.equal(admitted.queueKey,`item:api:${admitted.item}`)
  assert.equal(inspectReadiness(root,'copy')?.result.item,null)
  assert.equal(admissions,1);assert.equal(state()?.item,admitted.item)
  assert.equal((await success('show','api')).status,'queued')
  writeFileSync(join(root,'runtime.lock'),'fixture owner')
  writeFileSync(join(root,'work','owner.json'),JSON.stringify({running:[{id:'fixture-run',slug:'api',item:admitted.item}]}))
  const running=await success('run','api');assert.equal(running.status,'in-flight');assert.equal(running.activeRun,'fixture-run');assert.deepEqual(running.links.working,['open','work','--section','working','--item','fixture-run']);assert.equal(admissions,1)
  writeFileSync(join(root,'work','owner.json'),JSON.stringify({running:[]}))
  updateItem(root,'api',admitted.item,{state:'doing'})
  recordReadiness(root,'api',Object.fromEntries(['tests','errors','slowQueries','performance','logs','alerts','rollback','deploy'].map(name=>[name,{ready:true,how:`Fixture evidence for ${name}.`}])))
  updateItem(root,'api',admitted.item,{state:'branch',pr:'https://github.com/example/fixture/pull/1'})
  const waiting=await success('run','api');assert.equal(waiting.status,'waiting-approval');assert.equal(waiting.links.pr,'https://github.com/example/fixture/pull/1');assert.equal(admissions,1)
  updateItem(root,'api',admitted.item,{state:'done'})
  const saved=await success('show','api');assert.equal(saved.status,'saved');assert.ok(saved.checkedAt);assert.equal(saved.savedHead,null);assert.ok(saved.parts.find((part:{name:string})=>part.name==='tests').line.includes('Fixture evidence'))
  const rechecked=await success('run','api');assert.equal(rechecked.status,'admitted');assert.equal(rechecked.item,admitted.item);assert.equal(rechecked.savedHead,null);assert.equal(admissions,2)
  writeMode(root,{enabled:false})
  assert.equal((await success('show','api')).status,'held')
  const held=await success('run','api','--preview');assert.equal(held.status,'preview');assert.equal(held.reason,'work mode is off');assert.equal(admissions,2)
  const queuedWhileHeld=await success('run','api');assert.equal(queuedWhileHeld.status,'admitted');assert.equal(queuedWhileHeld.work,'queued');assert.equal(queuedWhileHeld.reason,'work mode is off');assert.equal(admissions,3)
})

test('development-checkout hobkin-app reaches inert offline verifier only when Work is off, enforcing confirmation, cancel, expiry and drift', async t => {
  const root = temporaryDirectory(t), token = 'fixture-offline-verifier-token', checkout = join(root, 'hobkin-app')
  for (const dir of [join(root, 'client'), checkout]) mkdirSync(dir)
  proposeProject(root, { slug: 'hobkin-app', name: 'Hobkin', path: checkout, level: 'important' })
  chooseProject(root, 'hobkin-app', 'important')
  writeFileSync(join(root, 'work', 'mode.json'), JSON.stringify({ enabled: false, yolo: { on: false }, machinesLook: false }))
  let head = 'd'.repeat(40), accepted = false, prompts = 0, verifications = 0, admissions = 0, refreshes = 0, onConfirm = () => {}
  const seat = { home: root, dataRoot: root, epoch: 'dev-owner', app: { refresh: async () => { refreshes++ } } }
  // Without an offline verifier callback, preview reports held and directs to the native verifier.
  const withoutVerifier = workYoloReadinessHttp(token, () => seat, async () => true, { inspect: inspectReadiness, head: async () => ({ branch: 'main', head }), admit: (r, p) => { admissions++; return admitReadiness(r, p) } })
  const s1 = createServer((req, res) => { if (!withoutVerifier(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => s1.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => s1.close(() => resolve())))
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: (s1.address() as AddressInfo).port, token }), { mode: 0o600 })
  const run = (...words: string[]) => new Promise<{ ok: boolean; stdout: string; stderr: string }>(resolve => execFile(process.execPath, [entry, 'work', 'yolo', 'readiness', ...words, '--home', root], { cwd: root, timeout: 15000, env: { HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '', PATH: process.env.PATH ?? '' } }, (err, stdout, stderr) => resolve({ ok: !err, stdout, stderr })))
  const ok = async (...words: string[]) => { const r = await run(...words); assert.ok(r.ok, `${r.stdout}\n${r.stderr}`); return JSON.parse(r.stdout) }
  const heldFallback = await ok('run', 'hobkin-app', '--preview')
  assert.equal(heldFallback.status, 'held')
  assert.equal(heldFallback.reason, 'Use the native offline readiness verifier.')
  assert.equal(admissions, 0)

  // With inert offlineReady, Work off uses the guarded offline verifier path.
  const withVerifier = workYoloReadinessHttp(token, () => seat, async prompt => { assert.ok(prompt.includes('offline readiness verifier')); assert.ok(prompt.includes(head)); prompts++; onConfirm(); return accepted }, {
    inspect: inspectReadiness,
    head: async () => ({ branch: 'main', head }),
    admit: (r, p) => { admissions++; return admitReadiness(r, p) },
    offlineReady: async slug => { assert.equal(slug, 'hobkin-app'); verifications++ },
    ttlMs: 60_000,
  })
  const s2 = createServer((req, res) => { if (!withVerifier(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => s2.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => s2.close(() => resolve())))
  const port2 = (s2.address() as AddressInfo).port
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: port2, token }), { mode: 0o600 })

  const preview = await ok('run', 'hobkin-app', '--preview')
  assert.equal(preview.status, 'preview'); assert.equal(preview.verifier, 'offline'); assert.equal(preview.head, head)
  assert.equal(prompts, 0); assert.equal(verifications, 0)
  // Declined confirmation refuses with zero verifier calls.
  assert.equal((await run('run', 'hobkin-app')).ok, false)
  assert.equal(prompts, 1); assert.equal(verifications, 0)
  // Head drift during confirmation refuses.
  accepted = true; onConfirm = () => { head = 'e'.repeat(40) }
  assert.equal((await run('run', 'hobkin-app')).ok, false)
  assert.equal(verifications, 0)
  // Turning Work on during confirmation invalidates the offline-only ticket.
  onConfirm = () => { writeMode(root, { enabled: true }) }
  assert.equal((await run('run', 'hobkin-app')).ok, false)
  assert.equal(verifications, 0)
  writeMode(root, { enabled: false })
  onConfirm = () => {}
  // Confirmed run with Work off invokes inert verifier once and never queues an item.
  const verified = await ok('run', 'hobkin-app')
  assert.equal(verified.status, 'verified'); assert.equal(verified.verifier, 'offline'); assert.equal(verified.queueKey, null)
  assert.equal(verifications, 1); assert.equal(refreshes, 1); assert.equal(admissions, 0)

  // Expired ticket fails closed (409 stale) with zero verifier calls.
  const expiring = workYoloReadinessHttp(token, () => seat, async () => { verifications += 100; return true }, {
    inspect: inspectReadiness, head: async () => ({ branch: 'main', head }), admit: admitReadiness,
    offlineReady: async () => { verifications += 100 }, ttlMs: 1,
  })
  const s3 = createServer((req, res) => { if (!expiring(req, res)) res.writeHead(404).end() })
  await new Promise<void>(resolve => s3.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => s3.close(() => resolve())))
  const url3 = `http://127.0.0.1:${(s3.address() as AddressInfo).port}/work/yolo/readiness`
  const hdrs = { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(root) }
  const p3 = await (await fetch(url3, { method: 'POST', headers: hdrs, body: JSON.stringify({ v: 1, action: 'preview', project: 'hobkin-app' }) })).json() as { generation: string }
  await new Promise(resolve => setTimeout(resolve, 15))
  const expired = await fetch(url3, { method: 'POST', headers: hdrs, body: JSON.stringify({ v: 1, action: 'run', project: 'hobkin-app', generation: p3.generation }) })
  assert.equal(expired.status, 409)
  assert.equal(verifications, 1)
})
