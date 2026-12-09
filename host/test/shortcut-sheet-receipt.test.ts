import assert from 'node:assert/strict'
import {EventEmitter,once} from 'node:events'
import {createServer} from 'node:http'
import {test} from 'node:test'
import {mkdtempSync,mkdirSync,realpathSync,rmSync,writeFileSync} from 'node:fs'
import {tmpdir} from 'node:os'
import {join} from 'node:path'
import type {WebSocket} from 'ws'
import {isUiDriveAction,isUiDriveView,type UiDriveAction} from '#shared/protocol/ui-drive.ts'
import {parseUiDrive,runUiDrive} from 'hobkin/src/cli/ui-drive.mjs'
import {UiDrive} from '../src/ui-drive.ts'

test('shortcut receipts are scope- and operation-bound at host and public CLI',async t=>{
  const home=realpathSync(mkdtempSync(join(tmpdir(),'shortcut-sheet-receipt-')))
  t.after(()=>rmSync(home,{recursive:true,force:true}));mkdirSync(join(home,'client'))
  const drive=new UiDrive({root:home,captureEpoch:()=> 'fixture'})
  t.after(()=>drive.close())
  const requests:UiDriveAction[]=[]
  let candidate:unknown
  const socket=Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(wire:string)=>{
    const request=JSON.parse(wire);requests.push(request.action)
    queueMicrotask(()=>{const message={type:'ui-receipt',id:request.id,ok:true,view:candidate};drive.receipt(socket,message,JSON.stringify(message))})
  }}) as unknown as WebSocket
  drive.open(socket,'/?ui=1')
  const server=createServer(async(request,response)=>{
    assert.equal(request.headers.authorization,'Bearer fixture-token');assert.equal(request.headers['x-hobkin-home'],encodeURIComponent(home))
    const chunks:Buffer[]=[];for await(const part of request)chunks.push(part)
    const body=JSON.parse(Buffer.concat(chunks).toString());assert.equal(body.v,1);assert.ok(isUiDriveAction(body.action));assert.equal(request.url,'/ui/run')
    response.setHeader('content-type','application/json');response.end(JSON.stringify(await drive.run(body.action,home)))
  })
  t.after(()=>server.close());server.listen(0,'127.0.0.1');await once(server,'listening')
  writeFileSync(join(home,'client','host.json'),JSON.stringify({port:(server.address() as {port:number}).port,token:'fixture-token'}))
  const base={screen:'settings',revision:2,visible:true,focus:'overlay',overlay:'dialog',selection:null,overlayStack:['dialog']}
  const opened={...base,shortcutSheet:{op:'open',status:'displayed',text:'⌘K Search'}}
  const read={...base,shortcutSheet:{op:'read',status:'displayed',text:'⌘K Search'}}
  const closed={...base,focus:'screen',overlay:null,overlayStack:[],shortcutSheet:{op:'close',status:'focus-restored',text:null}}
  const parsed=(command:string,args:string[])=>{const result=parseUiDrive(command,[...args,'--json']);assert.ok('action' in result&&isUiDriveAction(result.action));return result}
  const open=parsed('open',['shortcuts']),inspect=parsed('ui',['shortcuts','read']),close=parsed('ui',['shortcuts','close'])
  for(const [action,receipt] of [[open,opened],[inspect,read],[close,closed]] as const){
    assert.ok(isUiDriveView(receipt));candidate=receipt
    assert.deepEqual(JSON.parse(await runUiDrive(home,action)).view,receipt)
  }
  candidate=read;await assert.rejects(runUiDrive(home,open),/invalid/i)
  candidate={...base,overlayStack:['dialog','dialog'],shortcutSheet:opened.shortcutSheet};await assert.rejects(runUiDrive(home,open),/invalid/i)
  candidate={...base,focus:null,overlay:null,overlayStack:[],shortcutSheet:closed.shortcutSheet};await assert.rejects(runUiDrive(home,close),/invalid/i)
  candidate={...base,shortcutSheet:opened.shortcutSheet};await assert.rejects(runUiDrive(home,parsed('ui',['state'])),/invalid/i)
  // A Tip or general shell result never stands in for a mounted native sheet.
  candidate={screen:'spotlight',revision:2,visible:true,focus:'overlay',overlay:'spotlight',selection:null,overlayStack:['spotlight'],surface:'spotlight',controls:[{ref:'tip',role:'option',label:'Tip — General shortcuts',disabled:true,gestures:[]}]};await assert.rejects(runUiDrive(home,open),/invalid/i)
  const identity=['--id','pr:fixture/repo/1','--head','a'.repeat(40),'--layer','#1']
  const reviewOpen=parsed('open',['shortcuts','--scope','review',...identity]),reviewClose=parsed('reviews',['shortcuts','close',...identity]);
  const state={mode:'story',look:'graph',step:null,stepNumber:null,focus:[],whole:true,finder:false,outlineAsked:0,wire:null,flow:'left-to-right',seen:[],remainingUnseen:null,removed:[],confirmed:[],viewport:null,stepIds:[],pointed:null,moveKey:0,initialMoveKey:0,initialOutlineAsked:0,focusedGraph:false,foldedZones:[],openedGroups:[],affected:[],initialViewport:null,markedAll:false,position:null,available:null}
  const review={screen:'review',revision:2,visible:true,focus:null,selection:'pr:fixture/repo/1',overlay:'dialog',overlayStack:['shortcuts'],reviewWorkspace:{action:reviewOpen.action,state:{...state,panel:'Review shortcuts actual text',shortcutFocus:'sheet'}}}
  candidate=review;assert.ok(isUiDriveView(review));assert.deepEqual(JSON.parse(await runUiDrive(home,reviewOpen)).view,review)
  candidate={...review,reviewWorkspace:{...review.reviewWorkspace,action:{...reviewOpen.action,head:'b'.repeat(40)}}};await assert.rejects(runUiDrive(home,reviewOpen),/invalid/i)
  candidate={...review,overlay:null,overlayStack:[],reviewWorkspace:{action:reviewClose.action,state:{...state,panel:null}}};await assert.rejects(runUiDrive(home,reviewClose),/invalid/i)
  candidate={...review,overlay:null,overlayStack:[],reviewWorkspace:{action:reviewClose.action,state:{...state,panel:null,shortcutFocus:'restored'}}};assert.deepEqual(JSON.parse(await runUiDrive(home,reviewClose)).view,candidate)
  assert.ok(requests.some(action=>action.kind==='shortcut-sheet'));assert.ok(requests.some(action=>action.kind==='review-workspace'))
})
