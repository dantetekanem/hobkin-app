import { expect, test } from 'bun:test'
import { readCommitted, registerReading, type ReadingHost } from '../src/features/settings/readings-owner.ts'
import { isReadingsAction, isReadingsReceipt, matchesReadingsReceipt, parseReadingsArgs } from 'hobkin/src/cli/readings-settings-contract.mjs'

const host: ReadingHost = {home:'fixture',epoch:1,link:'open',snapshotReady:true}
function owner() {
  let visible = true, foreground = true, mounted = true
  const page = {hidden:false,hasFocus:()=>foreground,defaultView:{getComputedStyle:()=>({visibility:visible?'visible':'hidden'})}} as unknown as Document
  const node = {ownerDocument:page,get isConnected(){return mounted},getClientRects:()=>[{}],closest:()=>null,parentElement:null} as unknown as HTMLElement
  return {page,node,hide:()=>visible=false,blur:()=>foreground=false,unmount:()=>mounted=false}
}
const zero = {kind:'subscriptions' as const,value:{expanded:false,pi:{subscription:0,'sign-in':0,key:0,environment:0,cloud:0,launcher:0,connected:0},claude:null,antigravity:null}}
test('a committed read is scoped to its exact owner, foreground window and host epoch', () => {
  const f = owner(), other = owner()
  const cleanup = registerReading(f.node,host,zero)
  expect(readCommitted(f.node,f.page,host)).toEqual(zero)
  expect(readCommitted(other.node,other.page,host)).toBeUndefined()
  expect(readCommitted(f.node,other.page,host)).toBeUndefined()
  expect(readCommitted(f.node,f.page,{...host,epoch:2})).toBeUndefined()
  expect(readCommitted(f.node,f.page,{...host,home:'second'})).toBeUndefined()
  f.blur(); expect(readCommitted(f.node,f.page,host)).toBeUndefined()
  cleanup(); expect(readCommitted(f.node,f.page,host)).toBeUndefined()
})
test('hidden or retired owners and older cleanup cannot substitute another reading', () => {
  const f = owner()
  const first = registerReading(f.node,host,zero)
  const expanded = {...zero,value:{...zero.value,expanded:true}}
  registerReading(f.node,host,expanded)
  first()
  expect(readCommitted(f.node,f.page,host)).toEqual(expanded)
  f.hide(); expect(readCommitted(f.node,f.page,host)).toBeUndefined()
  f.unmount(); expect(readCommitted(f.node,f.page,host)).toBeUndefined()
})
test('closed read grammar distinguishes unknown and zero, rejects IDs, URLs and false link completion', () => {
  expect(parseReadingsArgs('stats',['show','--json'])).toEqual({action:{kind:'stats-show'},json:true})
  expect(parseReadingsArgs('about',['link','author'])).toEqual({action:{kind:'about-link',link:'author'},json:false})
  expect(()=>parseReadingsArgs('about',['link','https://example.test'])).toThrow()
  expect(isReadingsAction({kind:'subscriptions-show',fetch:true})).toBe(false)
  const receipt = {kind:'subscriptions-show',status:'applied',result:zero.value}
  expect(isReadingsReceipt(receipt)).toBe(true)
  expect(isReadingsReceipt({...receipt,result:{...zero.value,pi:null}})).toBe(true)
  expect(isReadingsReceipt({...receipt,result:{...zero.value,account:'id'}})).toBe(false)
  expect(isReadingsReceipt({...receipt,result:{...zero.value,claude:{installed:true,signedIn:null,plan:'account-id',remainingPercent:0}}})).toBe(false)
  expect(isReadingsReceipt({...receipt,kind:'subscriptions-expand'})).toBe(false)
  expect(isReadingsReceipt({kind:'about-link',link:'author',status:'applied'})).toBe(false)
  const handoff = {kind:'about-link',link:'author',status:'pending',result:'handoff'}
  expect(isReadingsReceipt(handoff)).toBe(true)
  expect(matchesReadingsReceipt({kind:'about-link',link:'website'},handoff)).toBe(false)
})

import { applyMountedReadings } from '../src/features/settings/readings-settings-window.ts'

test('read and link operations use only simulated mounted owners; reads do not start the panel or controls', async () => {
  let openCalls=0, clickCalls=0, epoch=1, focus:unknown=null
  const page = {
    hidden:false,hasFocus:()=>true,defaultView:{getComputedStyle:()=>({visibility:'visible'})},
    get activeElement(){return focus},querySelectorAll:()=>[],querySelector:()=>null,
  } as unknown as Document
  const window = {page, host:()=>({...host,epoch}),openStats:()=>{openCalls++},viewBlocked:()=>false,frame:async()=>{}}
  const signal = new AbortController().signal
  expect(await applyMountedReadings({kind:'stats-show'},signal,window)).toEqual({kind:'stats-show',status:'unavailable'})
  expect(await applyMountedReadings({kind:'subscriptions-show'},signal,window)).toEqual({kind:'subscriptions-show',status:'unavailable'})
  expect(await applyMountedReadings({kind:'about-link',link:'author'},signal,window)).toEqual({kind:'about-link',link:'author',status:'unavailable'})
  const node = (matches:string, children:Record<string,unknown[]>={}) => ({
    ownerDocument:page,isConnected:true,parentElement:null,getClientRects:()=>[{}],closest:()=>null,matches:()=>false,
    getAttribute:(name:string)=>name==='aria-label'?matches:null,querySelectorAll:(selector:string)=>children[selector]??[],
    focus(){focus=this}, scrollIntoView(){}, click(){clickCalls++},
  })
  const link=node('author'), about=node('about',{'[data-about-link="author"]':[link]})
  const sub=node('sub'); const section=node('Subscriptions',{'[data-readings-subscriptions]':[sub]})
  const root=node('root',{'section[aria-label]':[section],'[data-readings-about]':[about]})
  page.querySelector = ((selector:string)=>selector==='[data-active-canvas-screen="settings"]'?{querySelectorAll:()=>[root]}:null) as never
  registerReading(sub as unknown as HTMLElement,host,zero)
  expect(await applyMountedReadings({kind:'subscriptions-show'},signal,window)).toEqual({kind:'subscriptions-show',status:'applied',result:zero.value})
  epoch=2
  expect(await applyMountedReadings({kind:'subscriptions-show'},signal,window)).toEqual({kind:'subscriptions-show',status:'unavailable'})
  expect(await applyMountedReadings({kind:'about-link',link:'author'},signal,window)).toEqual({kind:'about-link',link:'author',status:'pending',result:'handoff'})
  expect(focus).toBe(link)
  expect(openCalls).toBe(0)
  expect(clickCalls).toBe(0)
})

test('stats show returns only the focused native panel’s same-window measurements', async () => {
  let epoch=1, opened=0
  const stats = {kind:'stats' as const,value:{fps:0,slowestMs:0,refreshHz:null,viewportWidth:800,viewportHeight:600,heapBytes:null,
    hostMemoryBytes:null,homeBytes:null,backupBytes:null,cpuPercent:0,systemMemoryBytes:null,systemMemoryTotalBytes:null,
    conversations:null,running:0,recentRuns:null,tokens:null,estimatedUsd:null,model:null,usageEvidence:'unknown' as const,telemetryStale:null,modelUsage:[]}}
  const page = {hidden:false,hasFocus:()=>true,defaultView:{getComputedStyle:()=>({visibility:'visible'})}} as unknown as Document
  const body = {ownerDocument:page,isConnected:true,parentElement:null,getClientRects:()=>[{}],closest:()=>null,matches:()=>false} as unknown as HTMLElement
  const panel = {...body,contains:(node:unknown)=>node===body,querySelectorAll:()=>[body]}
  Object.assign(page,{activeElement:body,querySelectorAll:()=>[panel]})
  const window = {page,host:()=>({...host,epoch}),openStats:()=>{opened++},frame:async()=>{},viewBlocked:()=>false}
  registerReading(body,host,stats)
  const signal=new AbortController().signal
  expect(await applyMountedReadings({kind:'stats-show'},signal,window)).toEqual({kind:'stats-show',status:'applied',result:stats.value})
  epoch++
  expect(await applyMountedReadings({kind:'stats-show'},signal,window)).toEqual({kind:'stats-show',status:'unavailable'})
  expect(opened).toBe(0)
  expect(isReadingsReceipt({kind:'stats-show',status:'applied',result:{...stats.value,heapBytes:'unknown'}})).toBe(false)
})

test('observed quota can be exhausted, unavailable, or bounded without returning bucket/account IDs', () => {
  const antigravity = {installed:true,signedIn:true,plan:'google ai ultra',route:'sign-in',remainingPercent:0,limits:[{windowSeconds:18000,remainingPercent:0,resetsAt:null}]}
  const receipt={kind:'subscriptions-show',status:'applied',result:{...zero.value,antigravity}}
  expect(isReadingsReceipt(receipt)).toBe(true)
  expect(isReadingsReceipt({...receipt,result:{...receipt.result,antigravity:{...antigravity,remainingPercent:null,limits:null}}})).toBe(true)
  expect(isReadingsReceipt({...receipt,result:{...receipt.result,antigravity:{...antigravity,limits:[{...antigravity.limits[0],id:'bucket'}]}}})).toBe(false)
})
