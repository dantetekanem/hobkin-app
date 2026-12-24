import assert from 'node:assert/strict'
import { EventEmitter, once } from 'node:events'
import { test } from 'node:test'
import { createServer } from 'node:http'
import { mkdtempSync, mkdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { parseUiDrive, runUiDrive } from '../../packages/hobkin/src/cli/ui-drive.mjs'
import { UiDrive } from '../src/ui-drive.ts'

const common = {revision:3, visible:true, focus:null, selection:null, overlay:null}
const collection = { integration:'github', screen:'github', collection:'github.issues.v1', project:'alpha', order:'oldest' } as const
const matrix = [
  {action:{kind:'update-window',op:'status'} as const,view:{...common,screen:'update',update:{op:'status',source:'packaged',version:'1.0.0',readiness:'ready',readyVersion:'1.1.0',sourceState:null}}},
  {action:{kind:'native-window',op:'hide'} as const,view:{...common,screen:'native-window',visible:false,nativeWindow:{op:'hide',state:{visible:false,focused:false,fullscreen:false,minimized:false,maximized:false},recovery:'ready',effect:'applied',route:null}}},
  {action:{kind:'open-collection', ...collection} as const, view:{...common, screen:'integration-screen', overlayStack:[], collection}},
  {action:{kind:'chat-window',op:'draft-show',target:'main:main'} as const,view:{...common,screen:'chat',chat:{op:'draft-show',target:'main:main',state:{hasText:false,writable:true,editor:false,slashVisible:false,images:[],quotes:[],kept:[],context:null,problemPresent:false},commands:null,handoff:null,chosen:null,transcript:null}}},
  {action:{kind:'history-window',op:'open',id:'main.jsonl'} as const,view:{...common,screen:'history',overlay:'veil',overlayStack:['veil'],history:{id:'main.jsonl'}}},
  {action:{kind:'open-report',id:'fixture-report',part:'short'} as const,view:{...common,screen:'reports',overlayStack:[],report:{id:'fixture-report',part:'short'}}},
  {action:{kind:'report-browse',op:'list'} as const,view:{...common,screen:'reports',overlayStack:[],reportBrowse:{kind:'all',category:null,routine:null,title:'',unread:false,counts:{all:0,scheduled:0,done:0,'catch-up':0},categories:[],rows:[],remaining:0,selected:null,reader:null}}},
  {args:['settings','--section','movement','--json'], view:{...common, screen:'settings', focus:'screen', settings:{kind:'open-settings',status:'applied',section:'movement'}}},
  {args:['work','--project','alpha','--section','queue','--item','item:alpha:123','--json'], view:{...common, screen:'work', overlay:'detail-queue', overlayStack:['detail-queue'], work:{tab:'work',section:'queue',project:'alpha',item:'item:alpha:123'}}},
  {args:['ludicrous','--source','run','--project','alpha','--run','run-one','--phase','plan-ready','--json'], view:{...common, screen:'ludicrous', overlayStack:[], ludicrous:{source:'run',project:'alpha',run:'run-one',phase:'plan-ready'}}},
]
const ordinary: UiDriveAction[] = [{kind:'state'},{kind:'read'},{kind:'open',screen:'work'},{kind:'click',ref:'fixture'},{kind:'shell',op:'trail'}]

test('Native window, alert, update, Chat, History, GitHub collection, Report, Report browse, Settings, Work and Ludicrous receipts cannot cross the public CLI or host dispatch families', async t => {
  const home = realpathSync(mkdtempSync(join(tmpdir(),'ui-receipt-families-')))
  t.after(() => rmSync(home,{recursive:true,force:true}))
  mkdirSync(join(home,'client'))
  let returned:unknown
  const server = createServer((req,res) => { req.resume(); res.setHeader('content-type','application/json'); res.end(JSON.stringify({ok:true, windowId:'fixture-window',home,view:returned})) })
  t.after(() => server.close())
  server.listen(0,'127.0.0.1'); await once(server,'listening')
  writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token:'fixture-token'}))
  const lifetime = new AbortController()
  const drive = new UiDrive({root:home,captureEpoch:()=> 'fixture', historyEpoch:()=> 'fixture', collectionLifetime:id=>id==='github' ? lifetime.signal : undefined})
  t.after(()=>drive.close())
  let id=''
  const socket = Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(text:string)=>{id=JSON.parse(text).id}}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const run = (action:UiDriveAction, view:unknown) => {
    const pending=drive.run(action,drive.home!)
    const message={type:'ui-receipt',id,ok:true,view}
    drive.receipt(socket,message,JSON.stringify(message))
    return pending
  }
  const families = [...matrix, {action:{kind:'alerts',op:'status'} as const,view:{...common,screen:'alerts',alerts:{op:'status',home,connection:3,permission:'prompt',sound:true,quietHours:{enabled:true,start:'22:00',end:'08:00',suppressingChime:true},routines:[],rows:[],navigation:null}}}]
  for (const entry of families) {
    const parsed=entry.action ? {action:entry.action,json:true} : parseUiDrive('open',entry.args)
    assert.ok('action' in parsed && isUiDriveAction(parsed.action))
    assert.ok(isUiDriveView(entry.view))
    for (const candidate of families) {
      returned=candidate.view
      const result=await run(parsed.action,returned)
      if(entry===candidate) {
        assert.ok(result.ok)
        assert.deepEqual(JSON.parse(await runUiDrive(home,parsed)).view,returned)
      } else {
        assert.equal(result.ok,false)
        await assert.rejects(runUiDrive(home,parsed),/Invalid UI/)
        const conflicting: unknown = {...candidate.view,...entry.view}
        assert.equal(isUiDriveView(conflicting),false)
        assert.equal((await run(parsed.action,conflicting)).ok,false)
        returned=conflicting
        await assert.rejects(runUiDrive(home,parsed),/Invalid UI/)
      }
    }
    returned=entry.view
    for(const action of ordinary) {
      assert.equal((await run(action,returned)).ok,false)
      await assert.rejects(runUiDrive(home,{action,json:true}),/Invalid UI/)
    }
  }
})
