import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import type { WebSocket } from 'ws'
import { isUiDriveAction, isUiDriveView, type UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { UiDrive } from '../src/ui-drive.ts'

const first = '12345678-0000-4000-8000-012345678901', next = '12345678-0000-4000-8000-012345678902'
const show = {kind:'layout',op:'show'} as const
const focus = {kind:'layout',op:'focus',agent:'job:b',ref:first} as const
const pane = {agent:'job:a',left:0,top:0,width:400,height:600}
const layout = {action:show,ref:first,panes:[pane,{...pane,agent:'job:b',left:410}],focusedAgent:'job:a',conversationWidth:null,dividers:[{line:null,after:0,axis:'row',position:50}]}
const base = {screen:'layout',revision:4,visible:true,focus:null,selection:null,overlay:null}
const view = {...base,layout}
const focused = {...base,layout:{...layout,action:focus,ref:next,focusedAgent:focus.agent}}

test('layout is a bounded evidence family, never an ordinary view, mixed receipt or unobserved success', () => {
  assert.ok(isUiDriveAction(show)); assert.ok(isUiDriveAction(focus)); assert.ok(isUiDriveView(view)); assert.ok(isUiDriveView(focused))
  for (const bad of [{...focus,command:'stop'}, {...focus,agent:'job:a\n'}, {...focus,agent:'a'}, {...show,ref:first}]) assert.equal(isUiDriveAction(bad),false)
  for (const bad of [{...view,overlayStack:[]}, {...view,controls:[]}, {...view,work:{}}, {...view,visible:false}, {...view,focus:'chat'}, {...view,screen:'agent'}, {...view,layout:{...layout,panes:[pane,pane]}}, {...view,layout:{...layout,panes:[],dividers:[],focusedAgent:null}}, {...view,layout:{...layout,panes:Array(7).fill(pane)}}, {...view,layout:{...layout,dividers:[{...layout.dividers[0],after:6}]}}, {...view,layout:{...layout,focusedAgent:'job:other'}}, {...view,layout:{...layout,panes:[{...pane,draft:'private'}]}}]) assert.equal(isUiDriveView(bad),false)
})

test('only the same seat may consume its last observed layout ref; wrong acknowledgments, stale revision and cross-family receipts fail', async t => {
  let epoch='owner', id='', sends=0
  const drive=new UiDrive({root:process.cwd(),captureEpoch:()=>epoch}); t.after(()=>drive.close())
  const socket=()=>Object.assign(new EventEmitter(),{OPEN:1,readyState:1,send:(s:string)=>{sends++; id=JSON.parse(s).id}}) as unknown as WebSocket
  let seat=socket(); drive.open(seat,'/?ui=1')
  const round=(action:UiDriveAction,answer:unknown)=>{
    const pending=drive.run(action,drive.home!)
    const message={type:'ui-receipt',id,ok:true,view:answer}; drive.receipt(seat,message,JSON.stringify(message)); return pending
  }
  assert.equal((await round(focus,focused)).ok,false); assert.equal(sends,0)
  for(const other of [{kind:'read'},{kind:'state'},{kind:'shell',op:'trail'},{kind:'open',screen:'settings'},{kind:'open-work',tab:'reviews'},{kind:'read-setting',key:'sound'},{kind:'open-ludicrous',source:'preflight'}] as const) {
    assert.equal((await round(other as UiDriveAction,view)).ok,false)
  }
  for(const bad of [{...base,screen:'home'}, {...view,settings:{}}, {...view,layout:{...layout,action:focus,ref:next}}, {...base,screen:'work',work:{tab:'reviews'},overlayStack:[]}]) assert.equal((await round(show,bad)).ok,false)
  for(const wrong of [view, {...focused,layout:{...focused.layout,focusedAgent:'job:a'}}, {...focused,layout:{...focused.layout,panes:[{...pane,agent:'job:b'}],dividers:[]}}, {...focused,revision:3}]) {
    assert.ok((await round(show,view)).ok); assert.equal((await round(focus,wrong)).ok,false)
    const count: number = sends; assert.equal((await round(focus,focused)).ok,false); assert.equal(sends,count)
  }
  assert.ok((await round(show,view)).ok); assert.ok((await round(focus,focused)).ok)
  const count: number = sends; assert.equal((await round(focus,focused)).ok,false); assert.equal(sends,count)
  seat.emit('close'); seat=socket(); drive.open(seat,'/?ui=1'); assert.equal((await round({...focus,ref:next},focused)).ok,false); assert.equal(sends,count)
  assert.ok((await round(show,view)).ok); epoch='other'; assert.equal((await round(focus,focused)).ok,false)
})

test('closed grid cannot attest an impossible axis, out-of-order divider index or no-op move', async () => {
  const row = {line:null,after:0,axis:'row',position:50}
  const panes = Array.from({length:4}, (_,i)=>({...pane,agent:`job:${i}`,left:i*410}))
  const invalidViews = [
    {...view,layout:{...layout,panes,focusedAgent:null,dividers:[row,{...row,after:1},{...row,line:0,axis:'column'}]}},
    {...view,layout:{...layout,dividers:[{...row,line:1}]}},
    {...view,layout:{...layout,dividers:[{...row,after:1}]}},
  ]
  for (const invalid of invalidViews) assert.equal(isUiDriveView(invalid),false)
  const {matchesLayoutChange}=await import('#shared/protocol/ui-drive-layout.ts')
  const move={kind:'layout',op:'move',agent:'job:b',target:'job:a',side:'right',ref:first} as const
  assert.ok(isUiDriveView(view) && isUiDriveView(focused))
  assert.equal(matchesLayoutChange(move,view.layout,{...focused.layout,action:move}),false)
})
