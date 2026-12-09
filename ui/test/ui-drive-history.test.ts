import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdirSync, writeFileSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { test } from 'node:test'
import { createRequire } from 'node:module'
import { initialize } from 'hobkin/src/cli/config.mjs'
const require = createRequire(import.meta.url)
const { HobkinRuntime } = require('hobkin/src/cli/runtime.mjs')
import { DEV_UI_ORIGIN } from '../../host/src/access.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from '../../host/test/support.ts'
import type { HistoryConversation, HistoryEntry } from '#shared/commands/registry.ts'
import { HostConnection, type SocketLike } from '../src/lib/host/connection.ts'
import { applyHostMessage, applyLink, initialHostState, isLive } from '../src/lib/host/state.ts'
import { mountedPage } from './mounted-page-fixture.ts'

const cli = fileURLToPath(new URL('../../packages/hobkin/src/cli/main.mjs', import.meta.url))
const ids = ['main-11111111-1111-4111-8111-111111111111.jsonl', 'main-22222222-2222-4222-8222-222222222222.jsonl'] as const

test('CLI opens the exact saved History transcript and Back, keeping private text in the mounted window', { timeout: 30000 }, async t => {
  const home = temporaryDirectory(t)
  const durable = ['abcdef01', 'abcdef02']
  const at = '2026-01-01T00:00:00.000Z'
  const config = initialize(home, {cwd:home, legacySources:[]})
  const seed = await HobkinRuntime.open(home, config, {createMain:()=>{throw Error('No dispatch')}})
  await seed.change((s: any) => {
    s.hobkins ??= {}; s.evidenceReceipts ??= {}
    for (const id of durable) {
      const run = `hobkin:${id}:1`
      s.hobkins[id] = {id,title:'Same durable title',titleBy:'user',cwd:home,engine:{kind:'tier',tier:'mid'},createdAt:at,lastAt:at,endedAt:at,state:'ended',waiting:null,turns:1,run:null}
      s.runs[run] = {id:run,kind:'background',title:'fixture',status:'completed',startedAt:at,createdAt:at,finishedAt:at,hobkin:{id,turn:1,asked:`private ${id}`},result:{status:'completed',text:`reply ${id}`,cost:null}}
      s.evidenceReceipts[run] = true
    }
  })
  await seed.close()
  let calls = 0
  const host = await hostFor(t, {root:home, keychain:false, integrationFolder:[], scripted:{reply: () => { calls++; return { text:'unexpected' } }}})
  const client = await Client.connect(host); afterTest(t, () => client.close()); await client.live()
  const folder = join(home, 'sessions'); mkdirSync(folder, {recursive:true})
  const now = '2026-01-01T00:00:00.000Z'
  for (const [n, id] of ids.entries()) writeFileSync(join(folder,id), [
    {type:'session', timestamp:now},
    {type:'message', id:'a', message:{role:'user',content:`private transcript ${n}`,timestamp:now}},
    {type:'session_info', id:'b', parentId:'a', name:'Same history title'},
  ].map(row => JSON.stringify(row)).join('\n')+'\n')
  const originals = ids.map(id => readFileSync(join(folder,id),'utf8'))
  const beforeMessages = client.view.messages.slice()
  const page = mountedPage()
  const previousLocation = Object.getOwnPropertyDescriptor(globalThis,'location')
  if (!previousLocation) Object.defineProperty(globalThis,'location',{configurable:true,value:{search:''}})
  const { createMountedUiDrive } = await import('../src/app/ui-drive-window.ts')
  const { useView } = await import('../src/app/view-store.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')
  const { useVoice } = await import('../src/features/voice/store.ts')
  const { hostStore } = await import('../src/lib/host/client.ts')
  const { historySelections } = await import('../src/app/history-window.ts')
  const previousObserver = Object.getOwnPropertyDescriptor(globalThis,'MutationObserver')
  const old = [useView.getState(),useSetup.getState(),useTour.getState(),useVoice.getState(),hostStore.getState()] as const
  Object.defineProperty(globalThis,'MutationObserver',{configurable:true,value:page.Observer})
  useView.setState({screen:'home', veil:null, spotlight:false, trail:[]})
  useSetup.setState({open:false}); useTour.setState({open:false}); useVoice.setState({open:false})
  afterTest(t, () => {
    useView.setState(old[0]); useSetup.setState(old[1]); useTour.setState(old[2]); useVoice.setState(old[3]); hostStore.setState(old[4],true)
    if(previousObserver) Object.defineProperty(globalThis,'MutationObserver',previousObserver); else Reflect.deleteProperty(globalThis,'MutationObserver')
    if(!previousLocation) Reflect.deleteProperty(globalThis,'location')
  })
  let selected: HistoryConversation | null = null
  let observed: string[] = []
  let rows: HistoryEntry[] = []
  const stop = useView.subscribe((state, prev) => {
    if(state.veil !== 'history' || prev.veil === 'history') return
    const veil = page.mark('history-veil','dialog',{'data-ui-drive-overlay':'veil','data-chat-veil':''})
    const owner = page.mark('history','presentation',{'data-history-owner':''}); owner.parentElement = veil
    const list = page.element({historyReadyList:''}), transcript = page.element({historyView:''})
    const renderList = () => { owner.selectors.delete('[data-history-view][data-history-id]'); owner.selectors.set('[data-history-ready-list]',list); page.changed() }
    historySelections.set(owner as unknown as Element, {
      open(id) {
        if(rows.filter(row => row.id === id).length !== 1) return false
        observed.push(id); owner.selectors.delete('[data-history-ready-list]')
        void client.run<HistoryConversation>('history.open',{id, discoveryOnly:true}).then(value => {
          selected = value; transcript.dataset.historyId = value.id; owner.selectors.set('[data-history-view][data-history-id]',transcript); page.changed()
        })
        return true
      },
      back() { selected = null; renderList(); return true },
    })
    void client.run<{conversations:HistoryEntry[]}>('history.list',{discoveryOnly:true}).then(value => { rows = value.conversations; renderList() })
  }); afterTest(t,stop)
  let state = initialHostState
  let ready!: () => void
  const live = new Promise<void>(resolve => { ready=resolve })
  const check = () => { if(isLive(state) && state.snapshotReady && state.snapshot.connection==='connected') ready() }
  const connection = new HostConnection({
    discover:async()=>({url:host.url,token:host.token}),
    createSocket:url=>new WebSocket(url,{headers:{origin:DEV_UI_ORIGIN}} as unknown as string[]) as unknown as SocketLike,
    onMessage: message=>{state=applyHostMessage(state,message);check()},
    onLink: link=>{state=applyLink(state,link);check()},
    createUiDrive:()=>createMountedUiDrive(page.document),
  })
  afterTest(t,()=>connection.stop()); connection.start(); await live; hostStore.setState(state,true)
  async function invokeAt(selectedHome:string, ...args:string[]) {
    const child = spawn(process.execPath,[cli,...args,'--json','--home',selectedHome],{cwd:home,env:{HOME:home,HOBKIN_HOME:home,PATH:process.env.PATH ?? ''},stdio:['ignore','pipe','pipe']})
    const output:Buffer[]=[], error:Buffer[]=[]; child.stdout.on('data',b=>output.push(b));child.stderr.on('data',b=>error.push(b))
    const [status] = await once(child,'close'); return {status,text:Buffer.concat(output).toString(),error:Buffer.concat(error).toString()}
  }
  const invoke=(...args:string[]) => invokeAt(home,...args)
  const run = async (...args:string[]) => {
    const result=await invoke(...args);assert.equal(result.status,0,result.error);assert.doesNotMatch(result.text,/private transcript|Same history title|Same durable title|private abcdef|reply abcdef/); return JSON.parse(result.text).view.history.id
  }
  assert.equal(await run('open','history',ids[1]),ids[1]); assert.equal((selected as HistoryConversation|null)?.messages[0]?.text,'private transcript 1')
  assert.equal(await run('ui','history-back'),null); assert.equal(selected,null)
  assert.equal(await run('history','show',ids[0]),ids[0]); assert.equal((selected as HistoryConversation|null)?.messages[0]?.text,'private transcript 0')
  assert.equal(await run('ui','history-back'),null)
  for (const id of durable.slice().reverse()) {
    const handle = `hobkin:${id}`
    assert.equal(await run('open','history',handle),handle)
    assert.deepEqual((selected as HistoryConversation|null)?.messages.map(m=>m.text), [`private ${id}`,`reply ${id}`])
    assert.equal(await run('ui','history-back'),null)
  }
  const absent=await invoke('open','history','main-33333333-3333-4333-8333-333333333333.jsonl'); assert.notEqual(absent.status,0); assert.equal(absent.text,'')
  const wrongHome=join(home,'wrong-home'); mkdirSync(join(wrongHome,'client'),{recursive:true}); writeFileSync(join(wrongHome,'client','host.json'),readFileSync(join(home,'client','host.json')))
  assert.match((await invokeAt(wrongHome,'open','history',ids[0])).error,/stale/)
  page.hide(true); const hidden=await invoke('open','history',ids[0]); assert.notEqual(hidden.status,0); assert.equal(hidden.text,''); page.hide(false)
  assert.notEqual((await invoke('ui','history-back')).status,0, 'Back is not a generic route action when the list is already open')
  assert.deepEqual(observed,[ids[1],ids[0],...durable.slice().reverse().map(id=>`hobkin:${id}`)])
  assert.equal(calls,0); assert.deepEqual(client.view.messages,beforeMessages); assert.deepEqual(ids.map(id=>readFileSync(join(folder,id),'utf8')),originals)
  await host.close()
  const reopened = await HobkinRuntime.open(home, config, {createMain:()=>{throw Error('No dispatch')}})
  try {
    await reopened.change((s:any)=>{
      assert.equal(Object.keys(s.runs).length,2)
      for(const id of durable) assert.deepEqual([s.hobkins[id].state,s.hobkins[id].turns,s.hobkins[id].run],['ended',1,null])
    })
  } finally { await reopened.close() }
})
