import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { uiDriveHttp } from '../src/ui-drive-http.ts'
import { parseUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import type { LiveSettingsAction } from '#shared/protocol/ui-drive-settings.ts'
import { UiDrive } from '../src/ui-drive.ts'

const action = { kind: 'refresh-settings', key: 'movement', version: 'a'.repeat(64) } as const
const view = { screen: 'settings-preference', revision: 3, visible: true, focus: null, overlay: null, selection: null, settings: {...action, status: 'applied'} }

test('closed settings grammar and strictly request-bound receipts', async t => {
  assert.equal(isUiDriveAction(action), true)
  assert.equal(isUiDriveAction({...action, value: 'arbitrary'}), false)
  assert.equal(isUiDriveView(view), true)
  assert.equal(isUiDriveView({...view, controls: []}), false)
  const home = process.cwd()
  const drive = new UiDrive({ root: home, captureEpoch: () => 'epoch' })
  t.after(() => drive.close())
  let id = ''
  const socket = Object.assign(new EventEmitter(), { OPEN: 1, readyState: 1, send: (text: string) => { id = JSON.parse(text).id } }) as unknown as WebSocket
  drive.open(socket, '/?ui=1')
  const run = async (request: LiveSettingsAction | {kind:'state'}, receipt: unknown) => {
    const running = drive.run(request, drive.home!)
    const message = {type: 'ui-receipt', id, ok: true, view: receipt}
    drive.receipt(socket, message, JSON.stringify(message))
    return running
  }
  for (const kind of ['state', 'read', 'open', 'click', 'shell'] as const) {
    const generic = kind === 'open' ? {kind,screen:'home'} as const : kind === 'click' ? {kind, ref:'fake'} : kind === 'shell' ? {kind,op:'trail'} as const : {kind}
    assert.equal((await run(generic as {kind:'state'}, view)).ok, false)
  }
  assert.equal((await run({kind:'open-settings'}, {...view, screen:'unavailable', visible:false, settings:{kind:'open-settings',status:'pending'}})).ok, false)
  assert.equal((await run(action, {...view, settings: {...view.settings, version: 'b'.repeat(64)}})).ok, false)
  assert.equal((await run(action, view)).ok, true)
  assert.equal((await run(action, {...view, revision: 2})).ok, false)
  const result = await run(action, {...view, revision: 4, screen: 'unavailable', visible: false, settings: {kind: action.kind, key: action.key, status: 'pending'}})
  assert.ok(result.ok && result.view.settings?.status === 'pending')
  const close={kind:'close-settings'} as const
  const returned={screen:'reports',revision:5,visible:true,focus:null,overlay:null,selection:null,settings:{...close,status:'applied',returnedTo:'reports'}}
  assert.equal((await run({kind:'state'},returned)).ok,false)
  assert.equal((await run(close,{...returned,screen:'home'})).ok,false)
  assert.equal((await run(close,returned)).ok,true)
  assert.equal((await run(close,{...returned,revision:4})).ok,false)
  assert.equal((await drive.run({...close,screen:'home'} as LiveSettingsAction,drive.home!)).ok,false)
})

test('public HTTP cannot dispatch refresh; CLI open has only reviewed section IDs', async t => {
  const token = 'fixture-token'; const home = process.cwd()
  const dispatched: LiveSettingsAction[] = []
  const drive = {home, run: async (request: LiveSettingsAction) => {dispatched.push(request); return {ok:false as const,error:{code:'unavailable' as const,message:'fixture'}}}} as unknown as UiDrive
  const handler = uiDriveHttp(token, drive)
  const server = createServer((req,res) => { if (!handler(req,res)) res.end() })
  t.after(() => server.close())
  server.listen(0,'127.0.0.1')
  await once(server,'listening')
  const port = (server.address() as {port:number}).port
  const request = (action: unknown) => fetch(`http://127.0.0.1:${port}/ui/run`, {method:'POST',headers:{'Content-Type':'application/json','X-Hobkin-Home':encodeURIComponent(home), authorization:`Bearer ${token}`},body:JSON.stringify({v:1, action})})
  assert.equal((await request(action)).status,403)
  assert.equal((await request({...action,value:'still'})).status,400)
  assert.deepEqual(dispatched,[])
  const plain = parseUiDrive('open',['settings','--json'])
  assert.ok('action' in plain)
  assert.deepEqual(plain, {action:{kind:'open',screen:'settings'},json:true})
  const parsed = parseUiDrive('open',['settings','--section','movement','--json'])
  assert.ok('action' in parsed)
  assert.deepEqual(parsed, {action:{kind:'open-settings',section:'movement'},json:true})
  assert.equal((await request(parsed.action)).status,503)
  assert.deepEqual(dispatched,[parsed.action])
  assert.deepEqual(parseUiDrive('settings',['close','--json']),{action:{kind:'close-settings'},json:true})
  assert.deepEqual(parseUiDrive('settings',['back']),{action:{kind:'close-settings'},json:false})
  assert.equal((await request({kind:'close-settings'})).status,503)
  assert.equal((await request({kind:'close-settings',target:'home'})).status,400)
  for (const args of [['settings','--section','../secret'], ['settings','--section','movement','--section','sound'], ['home','--section','sound']]) assert.throws(() => parseUiDrive('open',args))
})
