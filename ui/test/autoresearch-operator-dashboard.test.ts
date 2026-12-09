import { test, expect } from 'bun:test'
import { parseLog } from '#shared/autoresearch/log.ts'
import { autoresearchScope } from '#shared/protocol/autoresearch.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { WireSnapshot } from '#shared/protocol/snapshot.ts'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { projectAutoresearch, mountedAutoresearch } from '../src/features/autoresearch/operator-dashboard.ts'

const id='deadbeef', owner=`durable:${id}`, route=`agent:hobkin:${id}`
const row: HobkinSummary={id,title:'Twin',cwd:'/fixture/project',engine:{kind:'tier',tier:'high'},mode:'autoresearch',state:'waiting',turns:2,run:null,last:null,waiting:{since:'2026-01-01',seen:false},createdAt:'2026-01-01'}
const view={workDir:row.cwd,phase:'paused',playbook:true,problem:null,log:parseLog([
  '{"type":"config","name":"Bench","metricName":"ms"}',
  ...Array.from({length:8},(_,n)=>JSON.stringify({run:n+1,status:n===1?'crash':'keep',...(n===1?{}:{metric:8-n-1}),description:`fixture run ${n+1}`})),
].join('\n'))} as const

test('source projection keeps missing distinct from zero, history and off are truthful',()=>{
  const recent=projectAutoresearch(row,view,null,false,1000,null)!, all=projectAutoresearch(row,view,null,true,500,null)!
  expect(recent.rows.length).toBe(6);expect(recent.earlier).toBe(2)
  expect(all.rows.length).toBe(8);expect(all.rows[1]![2]).toBe('—');expect(all.rows[7]![2]).toBe('0')
  expect(all.summary.join('\n')).toContain('Progress: ★ ms: 0')
  expect(projectAutoresearch(row,{...view,phase:'off'},null,false,1000,null)).toMatchObject({nativeVisible:false,showing:'none',phase:'off'})
  expect(projectAutoresearch(row,null,null,false,1000,null)).toMatchObject({phase:'unrecorded',playbook:null,rows:[]})
  expect(projectAutoresearch({...row,mode:undefined},view,null,true,1000,null)).toBeUndefined()
})

test('All attests native expansion but bounds transport rows/columns and reports omissions',()=>{
  const log=parseLog(Array.from({length:400},(_,n)=>JSON.stringify({run:n+1,metric:n,status:'keep',description:'x'.repeat(300),metrics:Object.fromEntries(Array.from({length:10},(_,m)=>[`metric${n+m}`,n]))})).join('\n'))
  const receipt=projectAutoresearch(row,{...view,log,activationRecorded:false},null,true,1000,null)!
  expect(receipt.showing).toBe('all');expect(receipt.rows.length).toBeLessThan(400)
  expect(receipt.rows.length+receipt.earlier).toBe(400)
  expect(receipt.columns.length).toBe(32)
  expect(receipt.summary.join(' ')).toContain('not tagged with the conversation')
  expect(receipt.summary.join(' ')).toContain('No activation record')
  expect(receipt.summary.join(' ')).toContain('native table is unchanged')
  expect(new TextEncoder().encode(JSON.stringify(receipt)).length).toBeLessThan(48*1024)
})

test('exact native dashboard All/Fewer and resume focus refuse same-ID replacement, stale turn and nonlocal mode',async()=>{
  const prior=Object.getOwnPropertyDescriptor(globalThis,'location')
  if(!prior)Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const {agentActivityLanding}=await import('../src/app/agent-activity-window.ts')
  const {hostStore}=await import('../src/lib/host/client.ts')
  const old=hostStore.getState()
  let opened=false, clicked=0, focused=0, activeElement:unknown=null
  const marker={getAttribute:()=>id}
  const refresh=()=>mountedAutoresearch.set(marker as unknown as Element,projectAutoresearch(row,view,null,opened,1000,null)!)
  const toggle={getAttribute:()=>String(opened),click(){clicked++;opened=!opened;refresh()}}
  const resume={matches:()=>false,focus(){focused++;activeElement=resume},click(){throw Error('Never submit resume.')}}
  const active={dataset:{activeCanvasScreen:route},querySelectorAll:(s:string)=>s.includes('source')?[marker]:s.includes('toggle')?[toggle]:s.includes('resume')?[resume]:[]}
  const page={querySelector:()=>active,get activeElement(){return activeElement}} as unknown as Document
  const drawn=(node:Element|null|undefined):node is HTMLElement=>!!node
  const obs:UiDriveObservation={screen:'agent',routeKey:route,owner:{},visible:true,focus:null,overlay:null,overlayStack:[],selection:route,controls:[]}
  const snapshot=(hobkin:HobkinSummary)=>({connection:'connected',runs:[],hobkins:[hobkin]}) as unknown as WireSnapshot
  try{
    hostStore.setState({home:'fixture',link:'open',snapshotReady:true,owner:{state:'live',limits:{images:4,imageBytes:1024}},snapshot:snapshot(row)})
    refresh()
    const select=(kind:'autoresearch-dashboard'|'autoresearch-all'|'autoresearch-fewer'|'autoresearch-resume')=>agentActivityLanding(page,drawn,owner,{kind,id:'dashboard'})
    expect(select('autoresearch-dashboard')?.(obs)).toBe(true)
    const all=select('autoresearch-all')!;expect(all(obs)).toBe(false);expect(all(obs)).toBe(true)
    const fewer=select('autoresearch-fewer')!;expect(fewer(obs)).toBe(false);expect(fewer(obs)).toBe(true);expect(clicked).toBe(2)
    const held=select('autoresearch-resume')!;expect(held(obs)).toBe(true);expect(focused).toBe(1)
    const detail={kind:'autoresearch-resume',id:'dashboard'} as const
    const action={kind:'shell',op:'open-target',target:'agent',id:owner,detail} as const
    expect(isUiDriveAction(action)).toBe(true)
    const receipt={screen:'agent',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],agentDetail:{owner,...detail},autoresearch:{...projectAutoresearch(row,view,null,false,1000,null)!,resume:'focused'}}
    expect(isUiDriveView(receipt)).toBe(true)
    expect(receipt.autoresearch.scope).toBe(autoresearchScope(row))
    hostStore.setState({snapshot:snapshot({...row,createdAt:'replacement'})});expect(held(obs)).toBe(false)
    hostStore.setState({snapshot:snapshot({...row,turns:row.turns+1})});expect(held(obs)).toBe(false)
    hostStore.setState({snapshot:snapshot({...row,cwd:'/fixture/twin'})});expect(held(obs)).toBe(false)
    hostStore.setState({snapshot:snapshot({...row,mode:undefined})});expect(select('autoresearch-dashboard')).toBeUndefined()
    expect(focused).toBe(1)
  }finally{hostStore.setState(old,true);if(!prior) Reflect.deleteProperty(globalThis,'location')}
})
