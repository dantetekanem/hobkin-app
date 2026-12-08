import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { UiDrive } from '../src/ui-drive.ts'
import { parseUiDrive, runUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'

const action = {kind:'open-work', section:'queue', project:'alpha', item:'item:alpha:123'} as const
const generic = [{kind:'state'}, {kind:'read'}, {kind:'open', screen:'work'}, {kind:'click', ref:'fixture'}, {kind:'shell', op:'trail'}] as const
const view = {screen:'work', revision:3, visible:true, focus:null, selection:null, overlay:'detail-queue', overlayStack:['detail-queue'], work:{tab:'work', section:'queue', project:'alpha', item:action.item}}
const forged = [
  {...view, work:{...view.work, item:'item:alpha:124'}},
  {...view, work:{...view.work, tab:'reviews'}},
  {...view, work:{...view.work, project:'beta', item:'item:beta:123'}},
  {...view, overlayStack:['detail-queue','dialog']},
  {...view, overlay:'dialog'},
  {...view, controls:[]},
  {...view, work:{...view.work, grant:true}},
]

test('Work receipt is request-bound on the owner seat and refuses stale revision and epoch', async t => {
  assert.equal(isUiDriveAction(action), true)
  assert.equal(isUiDriveAction({...action, title:'not an ID'}), false)
  assert.equal(isUiDriveView(view), true)
  let epoch = 'epoch'
  const drive = new UiDrive({root: process.cwd(), captureEpoch: () => epoch})
  t.after(() => drive.close())
  let id = ''
  const socket = Object.assign(new EventEmitter(), { OPEN:1, readyState:1, send: (text:string) => { id = JSON.parse(text).id } }) as unknown as WebSocket
  drive.open(socket, '/?ui=1')
  const run = (request:UiDriveAction, receipt:unknown, beforeReceipt?:()=>void) => {
    const running = drive.run(request, drive.home!)
    beforeReceipt?.()
    const message = {type:'ui-receipt', id, ok:true, view:receipt}
    drive.receipt(socket, message, JSON.stringify(message))
    return running
  }
  for (const ordinary of generic) assert.equal((await run(ordinary,view)).ok, false)
  for (const bad of forged) assert.equal((await run(action,bad)).ok, false)
  assert.equal((await run(action,view)).ok, true)
  assert.equal((await run(action,{...view,revision:2})).ok, false)
  assert.equal((await run(action,view,()=>{epoch = 'new'})).ok, false)
})

test('public CLI parser and receipt decoder refuse mismatched or unsolicited Work evidence', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(),'ui-drive-work-')))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'client'))
  let returned:unknown = view
  const server = createServer((req,res) => { req.resume(); res.setHeader('content-type','application/json'); res.end(JSON.stringify({ok:true,windowId:'fixture-window',home,view:returned})) })
  t.after(() => server.close())
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token:'fixture-token'}))
  const parsed = parseUiDrive('open',['work','--project','alpha','--section','queue','--item',action.item,'--json'])
  assert.ok('action' in parsed)
  assert.deepEqual(parsed,{action,json:true})
  assert.deepEqual(parseUiDrive('open',['work','--json']),{action:{kind:'open',screen:'work'},json:true})
  assert.deepEqual(JSON.parse(await runUiDrive(home,parsed)).view,view)
  for (const bad of forged) {
    returned = bad
    await assert.rejects(runUiDrive(home,parsed), /Invalid UI Work receipt/)
  }
  returned = view
  for (const ordinary of generic) await assert.rejects(runUiDrive(home,{action:ordinary,json:true}), /Invalid UI receipt/)
})
