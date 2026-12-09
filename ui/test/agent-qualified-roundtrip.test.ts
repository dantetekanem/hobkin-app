import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { RunSummary } from '#shared/protocol/snapshot.ts'
import type { UiDriveView } from '#shared/protocol/ui-drive.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))

test('CLI opens exact qualified live agent identities through a scripted host and mounted window, never same-title replacements', { timeout: 60000 }, async t => {
  const temp = temporaryDirectory(t), home = join(temp, 'home')
  let modelCalls = 0
  const host = await hostFor(t, { root:home, keychain:false, integrationFolder:[], scripted:{reply:() => {modelCalls++; return {text:'Fixture'}}} })
  const page = mountedPage()
  for (const [key, value] of [['location', {search:''}], ['MutationObserver', page.Observer]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis, key, {configurable:true,value})
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis,key,prior); else Reflect.deleteProperty(globalThis,key) })
  }
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  // toggleMind reads the browser's current keyboard owner, rather than the drive's document.
  for (const [key, value] of [['document', page.document], ['HTMLElement', class FixtureElement {}]] as const) {
    const prior = Object.getOwnPropertyDescriptor(globalThis, key)
    Object.defineProperty(globalThis,key,{configurable:true,value})
    afterTest(t, () => { if (prior) Object.defineProperty(globalThis,key,prior); else Reflect.deleteProperty(globalThis,key) })
  }
  const previous = [hostStore.getState(), useView.getState(), useSetup.getState(), useTour.getState(), useVoice.getState()] as const
  afterTest(t, () => {hostStore.setState(previous[0],true); useView.setState(previous[1],true); useSetup.setState(previous[2],true); useTour.setState(previous[3],true); useVoice.setState(previous[4],true)})
  hostStore.setState(initialHostState,true)
  useView.setState({screen:'home',spotlight:false,veil:null,trail:[]}); useSetup.setState({open:false}); useTour.setState({open:false}); useVoice.setState({open:false})
  const at = '2026-11-30T00:00:00Z'
  const durable: HobkinSummary = {id:'aabbccdd',title:'Twin',cwd:temp,engine:{kind:'pi',model:'fixture/model',effort:'medium'},state:'waiting',turns:3,run:null,last:null,waiting:{since:at,seen:true},createdAt:at}
  const job = {id:'job-existing',title:durable.title,state:'running'} as RunSummary
  // The scripted host really owns the window connection. Inject inert fixture inventory in its
  // window snapshot; launching a job or asking an agent is not part of this journey.
  let hobkins = [durable], runs = [job]
  let hostState = initialHostState
  const apply = () => hostStore.setState({...hostState,snapshot:{...hostState.snapshot,hobkins,runs}},true)
  let ready!: () => void
  const live = new Promise<void>(resolve => {ready=resolve})
  const update = (state: typeof initialHostState) => {hostState=state; apply(); if (isLive(state) && state.snapshotReady && state.snapshot.connection === 'connected') ready()}
  const connection = new HostConnection({discover:async () => ({url:host.url,token:host.token}),createSocket:url => new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,onMessage:message=>update(applyHostMessage(hostState,message)),onLink:link=>update(applyLink(hostState,link)),createUiDrive:()=>createMountedUiDrive(page.document)})
  afterTest(t,()=>connection.stop())
  connection.start()
  const timer = setTimeout(ready,5000)
  try {await live; assert.ok(isLive(hostState) && hostState.snapshotReady)} finally {clearTimeout(timer)}
  let removeOnCommit = false, dropOwnerOnCommit = false, commits = 0
  afterTest(t,useView.subscribe((next,previous)=>{
    if (next.screen === previous.screen && next.openAgent === previous.openAgent) return
    queueMicrotask(()=>{
      commits++
      if (removeOnCommit && next.openAgent === job.id) {runs=[{...job,id:'job-replacement'}]; apply()}
      if (dropOwnerOnCommit) hostStore.setState({owner:null})
      page.mount(next.screen === 'agent' ? `agent:${next.openAgent}` : next.screen)
    })
  }))
  const run = (handle:string) => new Promise<{status:number|null,out:string,err:string}>((resolve,reject)=>{
    const child=spawn(process.execPath,[cli,'open','agent',handle,'--json','--home',home],{cwd:temp,env:{HOME:temp,HOBKIN_HOME:home,PATH:process.env.PATH ?? ''},stdio:['ignore','pipe','pipe']})
    let out='',err=''; child.stdout.on('data',chunk=>{out+=chunk}); child.stderr.on('data',chunk=>{err+=chunk}); child.on('error',reject); child.on('close',status=>resolve({status,out,err}))
  })
  const opened=async (handle:string,screen:string,route:string)=>{
    const result=await run(handle)
    assert.equal(result.status,0,result.err)
    assert.ok(!result.out.includes(host.token))
    const {view}=JSON.parse(result.out) as {view:UiDriveView}
    assert.equal(view.screen,screen); assert.equal(view.selection,handle)
    assert.deepEqual(view.selectedEntity,{kind:'agent',id:handle})
    assert.equal(page.mounted(),route)
  }
  const refused=async (handle:string)=>{
    const result=await run(handle)
    assert.notEqual(result.status,0,result.out); assert.equal(result.out,''); assert.ok(!result.err.includes(host.token))
  }
  const turns=()=>({durable:hostStore.getState().snapshot.hobkins?.map(row=>[row.id,row.turns]),mainMessages:hostState.messages.map(row=>row.id),modelCalls})
  const before=turns()
  await opened('durable:aabbccdd','agent','agent:hobkin:aabbccdd')
  await opened('job:job-existing','agent','agent:job-existing')
  await opened('job-existing','agent','agent:job-existing') // Legacy exact page ID.
  await opened('hobkin:aabbccdd','agent','agent:hobkin:aabbccdd')
  const commitBefore=commits
  await refused(durable.title)
  await refused('job:not-found')
  assert.equal(commits,commitBefore)
  // Route intent still targets the former job. Even its mounted marker is insufficient once
  // that exact identity is replaced in the live inventory by another same-name row.
  removeOnCommit=true
  await refused('job:job-existing')
  removeOnCommit=false
  assert.equal(page.mounted(),'agent:job-existing')
  await opened('job:job-replacement','agent','agent:job-replacement')
  dropOwnerOnCommit=true
  await refused('durable:aabbccdd')
  dropOwnerOnCommit=false
  apply()
  await opened('durable:aabbccdd','agent','agent:hobkin:aabbccdd')
  assert.deepEqual(turns(),before)
  await opened('main:main','mind','mind')
  assert.deepEqual(turns(),before)
})
