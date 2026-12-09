import { randomUUID } from 'node:crypto'
import { test, expect } from 'bun:test'
import { mkdtemp, mkdir, realpath, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { workflowsHttp, bindWorkflowTarget, offerWorkflowTarget, WorkflowObservations, workflowHandlers, type WorkflowAccessSeat } from '../src/workflows.ts'
import { main } from '../../packages/hobkin/src/cli/main.mjs'
import { runCommand } from '../src/commands.ts'
import { matchesWorkflowTarget, matchesSpotlightWorkflowReceipt, type WorkflowTargetAction } from '../../packages/hobkin/src/cli/workflow-target-contract.mjs'

test('Spotlight offers pin a pressable definition and running integration instance before choosing', () => {
  let lifetime = new AbortController()
  const other = new AbortController()
  let running = true, present = true, enabled = true
  const capture = ():WorkflowAccessSeat => ({home:'/fixture',epoch:'fixture-epoch',catalog:[{id:'alpha',name:'Alpha',running},{id:'beta',name:'Beta',running:true}],details:[{id:'alpha',paused:!running,workflowFolder:true},{id:'beta',paused:false,workflowFolder:true}],rows:[
    ...(present ? [{id:'alpha/digest',integration:'alpha',title:'Same digest',enabled,cadence:null,on:['press']}] : []),
    {id:'beta/digest',integration:'beta',title:'Same digest',enabled:true,cadence:null,on:['press']},
  ],lifetime:id=>id==='alpha'&&running?lifetime.signal:id==='beta'?other.signal:undefined})
  const alpha = offerWorkflowTarget(capture,'alpha/digest','fixture:ref-1')!
  const beta = offerWorkflowTarget(capture,'beta/digest','fixture:ref-2')!
  expect(alpha.action.id).toBe('alpha/digest')
  expect(beta.action.id).toBe('beta/digest')
  expect(alpha.guard()).toBe(true)
  const receipt = {screen:'routines',revision:1,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],workflowTarget:{id:alpha.action.id,operation:'run',enabled:true,presses:true,handedOff:true,executed:false,handoff:randomUUID(),spotlightRef:alpha.action.spotlightRef}}
  expect(matchesWorkflowTarget(alpha.action,receipt)).toBe(true)
  expect(matchesWorkflowTarget(beta.action,receipt)).toBe(false)
  expect(matchesSpotlightWorkflowReceipt(alpha.action.spotlightRef,receipt)).toBe(true)
  expect(matchesSpotlightWorkflowReceipt(beta.action.spotlightRef,receipt)).toBe(false)
  lifetime.abort(); lifetime = new AbortController()
  expect(alpha.guard()).toBe(false)
  expect(beta.guard()).toBe(true)
  const replacement = offerWorkflowTarget(capture,'alpha/digest','fixture:ref-3')!
  expect(replacement.guard()).toBe(true)
  expect(replacement.action.version).not.toBe(alpha.action.version)
  running=false
  expect(replacement.guard()).toBe(false)
  expect(offerWorkflowTarget(capture,'alpha/digest','fixture:ref-4')).toBeNull()
  running=true; present=false
  expect(offerWorkflowTarget(capture,'alpha/digest','fixture:ref-4')).toBeNull()
  present=true; enabled=false
  expect(offerWorkflowTarget(capture,'alpha/digest','fixture:ref-4')).toBeNull()
  expect(replacement.guard()).toBe(false)
})

// Script the local transport entirely in-process. No listener, network, worker, provider, or actual workflow is started.
test('public workflows commands discover live contributions and only request an exact user handoff', async () => {
  const home = await realpath(await mkdtemp(join(tmpdir(), 'hobkin-workflow-access-')))
  const token = 'fixture-secret-token-never-print'
  const port = 37894
  await mkdir(join(home, 'client'))
  await writeFile(join(home, 'client', 'host.json'), JSON.stringify({ port, token }))
  const source = join(home, 'workflow-fixture.md')
  await writeFile(source, 'fixture source')
  let active = new AbortController(), running = true, disabled = false, changed = false, rotate = false, during = false, replace = false, wrong = false
  let handoffs = 0, providerCalls = 0
  const capture = ():WorkflowAccessSeat => ({ home, epoch:'epoch-fixture', catalog:[{id:'echo',name:'Echo',running},{id:'paused',name:'Paused',running:false}], details:[{id:'echo',paused:!running,workflowFolder:true},{id:'paused',paused:true,workflowFolder:true}], rows:[
    { id:'echo/digest', integration:'echo', title:'Digest', enabled:!disabled, ...(!disabled?{enabledAt:'2026-01-01T00:00:00Z'}:{}), cadence:null, on:['press'], path:source, prompt:changed?'different':'fixture-private-prompt' },
    { id:'echo/scheduled', integration:'echo', title:'Scheduled', enabled:true, cadence:'daily', on:[] },
    { id:'paused/digest', integration:'paused', title:'Held', enabled:true, cadence:null, on:['press'] },
  ],lifetime:id=>id==='echo'&&running?active.signal:undefined })
  let now=0, seatLive=true
  const nativeSeat={}
  const observations=new WorkflowObservations(()=>now)
  const inventory = workflowsHttp(token,capture,observations)
  const originalFetch=globalThis.fetch
  const messages:string[]=[]
  globalThis.fetch= (async (input: string|URL|Request, init?:RequestInit) => {
    const url = new URL(String(input))
    const headers = Object.fromEntries(new Headers(init?.headers).entries())
    messages.push(`${init?.method} ${url.pathname}`)
    expect(headers.authorization).toBe(`Bearer ${token}`)
    expect(headers['x-hobkin-home']).toBe(encodeURIComponent(home))
    if(url.pathname==='/ui/run') {
      const {action}=JSON.parse(String(init?.body)) as {action:WorkflowTargetAction}
      if(rotate){ active.abort(); active=new AbortController(); rotate=false }
      const guard=bindWorkflowTarget(capture,action)
      const stale=()=>new Response(JSON.stringify({ok:false,error:{code:'stale',message:'stale fixture'}}),{status:409})
      if(!guard?.()) return stale()
      if(during){changed=true;during=false}
      if(replace){await writeFile(source,'replacement fixture source');replace=false}
      if(!guard()) return stale()
      handoffs++
      // A native navigation receipt, never a run or switch request. An incorrect receipt must be refused.
      const handoff=randomUUID()
      if(!wrong) expect(observations.issue(handoff,action,nativeSeat,()=>seatLive,guard)).toBe(true)
      const view={screen:'routines',revision:handoffs,visible:true,focus:null,overlay:null,selection:null,overlayStack:[],workflowTarget:{id:wrong?'echo/scheduled':action.id,operation:action.operation,enabled:action.enabled,presses:action.presses,handedOff:true,executed:false,handoff}}
      if (!wrong) expect(matchesWorkflowTarget(action,view)).toBe(true)
      return new Response(JSON.stringify({ok:true,windowId:'fixture-window',home,view}))
    }
    let reply:Response|undefined, status=0
    const response={writeHead(code:number){status=code;return response},end(text:string){reply=new Response(text,{status})}} as unknown as ServerResponse
    const request={url:url.pathname,method:init?.method,headers:{...headers,host:`127.0.0.1:${port}`},socket:{remoteAddress:'127.0.0.1',localPort:port}} as IncomingMessage
    if(!inventory(request,response)){providerCalls++;throw Error('Unexpected executor endpoint')}
    return reply!
  }) as typeof fetch
  const command=async (...args:string[])=>{let text='';await main(['workflows',...args,'--home',home],{write:(part:string)=>{text+=part}});return text}
  try {
    const list=JSON.parse(await command('list','--json'))
    expect(list.workflows.map((row:{id:string})=>row.id)).toEqual(['echo/digest','echo/scheduled'])
    expect(list.integrations.find((row:{id:string})=>row.id==='paused').state).toBe('paused')
    expect(JSON.stringify(list)).not.toContain('fixture-private-prompt')
    expect(await command('show','echo/digest')).toContain('enabled')
    expect(handoffs).toBe(0)
    await expect(command('show','paused/digest')).rejects.toThrow('paused')
    await expect(command('run','echo/scheduled')).rejects.toThrow('not enabled for a user press')
    expect(JSON.parse(await command('run','echo/digest','--json')).executed).toBe(false)
    expect(JSON.parse(await command('run','echo/digest','--json')).executed).toBe(false)
    expect(handoffs).toBe(2)
    expect(await command('disable','echo/digest')).toContain('Not run or changed')
    expect(await command('enable','echo/digest')).toContain('already enabled')
    disabled=true
    expect(await command('show','echo/digest')).toContain('disabled')
    await expect(command('run','echo/digest')).rejects.toThrow('Nothing ran')
    expect(await command('enable','echo/digest')).toContain('Not run or changed')
    // Native action response sinks only; no actual workflow/provider is dispatched.
    disabled=false
    const runHandoff=async()=>JSON.parse(await command('run','echo/digest','--json')).handoff as string
    const read=async(handoff:string)=>JSON.parse(await command('outcome',handoff,'--json'))
    const run='once:'+'a'.repeat(64)
    const candidate=()=>capture().rows![0]
    let nativeCalls=0
    const invoke=async(handoff:string, options:{old?:boolean;refuse?:boolean;reload?:boolean}={})=>{
      const observation=observations.begin(handoff,nativeSeat,'echo/digest','run')
      if (!observation) return false
      const handlers=workflowHandlers({verify:observation.verify,app:()=>({workflowObservationVersion:options.old?undefined:1,startWorkflow:async(_id,_input,verify)=>{
        if(!verify?.(candidate())) throw Error('stale')
        nativeCalls++
        if(options.reload){active.abort();active=new AbortController()}
        if(options.refuse) throw Error('declined')
        return {run}
      }})})
      const result=await runCommand(handlers,'workflow.run',{id:'echo/digest'})
      observation.finish(result)
      return result.ok
    }
    let handoff=await runHandoff()
    expect(await read(handoff)).toEqual({handoff,status:'unobserved'})
    expect(nativeCalls).toBe(0)
    expect(observations.begin(handoff,{},'echo/digest','run')).toBeUndefined()
    expect(await invoke(handoff)).toBe(true)
    expect(await read(handoff)).toEqual({handoff,status:'run-returned',run})
    expect(await invoke(handoff)).toBe(false)
    expect(nativeCalls).toBe(1)
    handoff=await runHandoff()
    expect(await invoke(handoff,{refuse:true})).toBe(false)
    expect(await read(handoff)).toEqual({handoff,status:'refused'})
    handoff=await runHandoff()
    expect(await invoke(handoff,{old:true})).toBe(false)
    expect(await read(handoff)).toEqual({handoff,status:'refused'})
    expect(nativeCalls).toBe(2)
    handoff=await runHandoff()
    active.abort();active=new AbortController()
    expect(await invoke(handoff)).toBe(false)
    expect(await read(handoff)).toEqual({handoff,status:'unobserved'})
    handoff=await runHandoff()
    expect(await invoke(handoff,{reload:true})).toBe(true)
    expect(await read(handoff)).toEqual({handoff,status:'unobserved'})
    handoff=await runHandoff()
    now+=120_001
    expect(await invoke(handoff)).toBe(false)
    expect(await read(handoff)).toEqual({handoff,status:'unobserved'})
    handoff=await runHandoff()
    seatLive=false
    expect(await invoke(handoff)).toBe(false)
    expect(await read(handoff)).toEqual({handoff,status:'unobserved'})
    seatLive=true
    handoff=JSON.parse(await command('disable','echo/digest','--json')).handoff
    const beforeSwitch=observations.begin(handoff,nativeSeat,'echo/digest','disable')!
    const switched=await runCommand(workflowHandlers({verify:beforeSwitch.verify,app:()=>({workflowObservationVersion:1,setWorkflowEnabled:async(id,enabled,verify)=>{
      if(!verify?.(candidate())) throw Error('stale')
      disabled=!enabled
      nativeCalls++
      return {id,enabled}
    }})}),'workflow.enable',{id:'echo/digest',on:false})
    beforeSwitch.finish(switched)
    expect(await read(handoff)).toEqual({handoff,status:'switch-saved',enabled:false})
    expect(nativeCalls).toBe(4)
    disabled=false; rotate=true
    await expect(command('run','echo/digest')).rejects.toThrow('stale')
    during=true
    await expect(command('run','echo/digest')).rejects.toThrow('stale')
    replace=true
    await expect(command('run','echo/digest')).rejects.toThrow('stale')
    wrong=true
    await expect(command('run','echo/digest')).rejects.toThrow('Invalid UI receipt')
    running=false
    await expect(command('run','echo/digest')).rejects.toThrow('paused')
    expect(providerCalls).toBe(0)
    expect(messages.every(message=>message.startsWith('GET /workflows/')||message==='POST /ui/run')).toBe(true)
  } finally { globalThis.fetch=originalFetch;await rm(home,{recursive:true,force:true}) }
})
