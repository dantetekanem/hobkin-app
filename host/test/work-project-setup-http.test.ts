import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter } from 'node:events'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { readMode, readProjects, startWork } from 'hobkin/src/cli/work/store.mjs'
import { workProjectSetupHttp } from '../src/work-project-setup-http.ts'
import { parseWorkProjectSetup } from '../../packages/hobkin/src/cli/work/project-setup-contract.mjs'

const token = 'a-dummy-test-token-not-a-real-host-token-12345'
const fake = (handler: ReturnType<typeof workProjectSetupHttp>, home: string, body: object) => new Promise<{ status: number; body: any }>((resolve) => {
  const req = Object.assign(new EventEmitter(), {
    url: '/work/project-setup', method: 'POST', socket: { localPort: 4321, remoteAddress: '127.0.0.1' },
    headers: { host: '127.0.0.1:4321', authorization: `Bearer ${token}`, 'content-type': 'application/json', 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(home) },
  })
  const response = Object.assign(new EventEmitter(), { status: 0, destroyed: false, writableEnded: false,
    writeHead(status: number) { this.status = status; return this },
    end(text: string) { this.writableEnded = true; resolve({ status: this.status, body: JSON.parse(text) }); return this },
  })
  assert.equal(handler(req as unknown as IncomingMessage, response as unknown as ServerResponse), true)
  req.emit('data', Buffer.from(JSON.stringify(body)))
  req.emit('end')
})

test('project setup grammar is closed and never captures legacy add', () => {
  assert.equal(parseWorkProjectSetup(['add','project','/x']), null)
  assert.deepEqual(parseWorkProjectSetup(['project','new','/x','--kind','goal','--wants-file','-']), { request: { action: 'new', path: '/x', kind: 'goal', yolo: false }, wantsStdin: true, json: false })
  assert.throws(() => parseWorkProjectSetup(['project','new','/x','--kind','goal']))
  assert.throws(() => parseWorkProjectSetup(['project','new','/x','--kind','goal','--wants-file','-','--yolo']))
  assert.throws(() => parseWorkProjectSetup(['discover','/x']))
  assert.throws(() => parseWorkProjectSetup(['setup','/x','--pick','/x/y','--pick','/x/y']))
})

test('inspection, preview, denial and stale confirmation never initialize a repository or register a project', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'work-setup-test-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home'), plain = join(base, 'plain'), file = join(base, 'file')
  mkdirSync(home); mkdirSync(plain); writeFileSync(file, 'text'); writeFileSync(join(plain, 'directions.md'), 'old')
  const seat = { home, dataRoot: home, epoch: 'test-epoch', app: {} }
  let approval = false, prompted = 0
  const handler = workProjectSetupHttp(token, () => seat, async (_prompt, _signal) => { prompted++; return approval })
  const call = (body: object) => fake(handler, home, body)
  assert.equal((await call({action:'inspect',path:file})).body.look.found, 'file')
  assert.equal((await call({action:'inspect',path:join(base,'missing')})).body.look.found, 'missing')
  const request = {action:'new',path:plain,kind:'goal',yolo:false,wants:'Keep my own words.'}
  const preview = (await call(request)).body
  assert.equal(preview.effects.initializeGit, true)
  assert.equal(preview.effects.initialLocalCommit, true)
  assert.equal(preview.effects.startsWork, false)
  assert.equal(preview.filesystemEntries, 1)
  assert.equal(prompted, 0)
  assert.equal((await call({...request,confirm:preview.version})).body.code, 'cancelled')
  approval = true; writeFileSync(join(plain, 'directions.md'), 'different')
  assert.equal((await call({...request,confirm:preview.version})).body.code, 'stale')
  assert.equal(prompted, 1, 'stale confirmation is refused before prompting')
  assert.equal(existsSync(join(plain,'.git')), false)
  assert.deepEqual(readProjects(home), [])
  assert.equal(readMode(home).enabled, false)
})

test('setup lists only its canonical children, preserves known selections and reports actual persisted outcomes', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'work-setup-test-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home'), folder = join(base, 'projects'), repo = join(folder, 'one'), plain = join(folder, 'plain'), other = join(base, 'other')
  mkdirSync(home); mkdirSync(join(repo, '.git'), { recursive: true }); mkdirSync(plain); mkdirSync(join(other,'.git'), {recursive:true})
  const seat = { home, dataRoot: home, epoch: 'test-epoch', app: {} }
  const handler = workProjectSetupHttp(token, () => seat, async () => true)
  const call = (body: object) => fake(handler, home, body)
  const listing = (await call({action:'discover', path:folder})).body.listing
  assert.deepEqual(new Set(listing.projects.map((row: {path:string}) => row.path)), new Set([repo,plain]))
  assert.equal(readMode(home).folder, null)
  const newProject = {action:'new',path:repo,kind:'code',yolo:false,wants:'My exact words'}
  const preview = (await call(newProject)).body
  assert.equal(preview.effects.initializeGit, false)
  const made = await call({...newProject,confirm:preview.version})
  assert.equal(made.status, 200)
  assert.equal(made.body.project.slug,'one')
  assert.equal(readFileSync(join(home,'work','one','directions.md'),'utf8'),'My exact words\n')
  assert.equal((await call({action:'inspect',path:repo})).body.look.known.slug,'one')
  const namesake = join(other, 'one'); mkdirSync(namesake)
  const namesakeLook = (await call({action:'inspect',path:namesake})).body.look
  assert.equal(namesakeLook.known,null)
  assert.equal(namesakeLook.namesake,repo)
  assert.equal((await call({action:'new',path:namesake,kind:'code',yolo:false})).body.version,null)
  assert.equal((await call({action:'setup',path:folder,picks:[other]})).body.version,null)
  const setup = {action:'setup',path:folder,picks:[repo,plain]}
  const before = (await call(setup)).body
  assert.deepEqual(before.choices.map((row: {outcome:string})=>row.outcome),['left','skipped'])
  const done = (await call({...setup,confirm:before.version})).body
  assert.deepEqual(done.projects.map((row: {outcome:string})=>row.outcome),['left','skipped'])
  assert.equal(done.folder.saved,folder)
  assert.equal(readMode(home).enabled,false)
  assert.deepEqual(readProjects(home).map(row=>row.slug),['one'])
  assert.equal(existsSync(join(plain,'.git')),false)
})

test('approved goal registration initializes exactly one local repository and persists the chosen directions', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'work-setup-test-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base, 'home'), folder = join(base, 'goal')
  mkdirSync(home); mkdirSync(folder); writeFileSync(join(folder,'plan.md'),'One step')
  const seat = { home, dataRoot: home, epoch: 'test-epoch', app: {} }
  const handler = workProjectSetupHttp(token, () => seat, async () => true)
  const request = {action:'new',path:folder,kind:'goal',wants:'Finish this plan.',yolo:false}
  const before = (await fake(handler, home, request)).body
  assert.equal(existsSync(join(folder,'.git')), false)
  const done = (await fake(handler, home, {...request,confirm:before.version})).body
  assert.equal(done.project.kind,'goal')
  assert.equal(done.gitInitialized,true)
  const git = (...args:string[]) => execFileSync('git',['-C',folder,...args],{encoding:'utf8'}).trim()
  assert.equal(git('rev-list','--count','HEAD'),'1')
  assert.equal(git('remote'),'')
  assert.equal(git('show','HEAD:plan.md'),'One step')
  assert.equal(readMode(home).enabled,false)
  assert.equal(readFileSync(join(home,'work','goal','directions.md'),'utf8'),'Finish this plan.\n')
})

test('setup with running auto-pick keeps the original root and proposes instead of taking', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'work-setup-test-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base,'home'), oldRoot = join(base,'old'), newRoot = join(base,'new'), child = join(newRoot,'repository')
  mkdirSync(home); mkdirSync(oldRoot); mkdirSync(join(child,'.git'),{recursive:true})
  startWork(home,oldRoot,{autoPick:true}) // fixture state only, no director or worker
  const seat = { home, dataRoot:home, epoch:'test-epoch', app:{} }
  const handler = workProjectSetupHttp(token, () => seat, async () => true)
  const request = {action:'setup',path:newRoot,picks:[child]}
  const before = (await fake(handler,home,request)).body
  assert.equal(before.choices[0].outcome,'proposed')
  assert.equal(before.effects.saveFolder,false)
  assert.deepEqual(readProjects(home),[])
  const done = (await fake(handler,home,{...request,confirm:before.version})).body
  assert.equal(done.folder.saved,oldRoot)
  assert.equal(done.projects[0].outcome,'proposed')
  assert.equal(readProjects(home)[0]?.state,'proposed')
  assert.equal(readMode(home).autoPick,true)
})

test('YOLO is an exact separate request and a replaced seat cannot turn it on after registration', async t => {
  const base = realpathSync(mkdtempSync(join(tmpdir(), 'work-setup-test-')))
  t.after(() => rmSync(base, { recursive: true, force: true }))
  const home = join(base,'home'), first = join(base,'first'), second = join(base,'second')
  mkdirSync(home); mkdirSync(join(first,'.git'),{recursive:true}); mkdirSync(join(second,'.git'),{recursive:true})
  const seat = { home, dataRoot:home, epoch:'test-epoch', app:{} }
  const handler = workProjectSetupHttp(token, () => readProjects(home).some(row=>row.slug==='second') ? null : seat, async () => true)
  const request = {action:'new',path:first,kind:'code',yolo:true}
  const before = (await fake(handler,home,request)).body
  assert.equal(before.effects.requestYolo,true)
  assert.equal(readMode(home).yoloProjects,undefined)
  const done = (await fake(handler,home,{...request,confirm:before.version})).body
  assert.equal(done.project.slug,'first')
  assert.equal(done.yolo,'enabled')
  assert.deepEqual(readMode(home).yoloProjects,{first:true})
  const next = {...request,path:second}
  const preview = (await fake(handler,home,next)).body
  const refused = (await fake(handler,home,{...next,confirm:preview.version})).body
  assert.equal(refused.project.slug,'second')
  assert.equal(refused.yolo,'refused')
  assert.equal(readProjects(home).find(row=>row.slug==='second')?.state,'chosen')
  assert.deepEqual(readMode(home).yoloProjects,{first:true})
  assert.equal(readMode(home).enabled,false)
})
