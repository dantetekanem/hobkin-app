import { expect, test } from 'bun:test'
import { matchesVoiceWindow, type VoiceWindowAction } from 'hobkin/src/cli/voice-window-contract.mjs'

test('mounted voice controls suppress or stop only, and capture/reconnect/preset are exact focus handoffs', async () => {
  const {useVoice} = await import('../src/features/voice/store.ts')
  const {mountedVoiceWindow} = await import('../src/features/voice/window.ts')
  const prior = useVoice.getState()
  const calls = {pause:0,interrupt:0,cancel:0,end:0,forbidden:0}
  const forbidden = () => { calls.forbidden++; throw Error('capture or credential access forbidden in fixture') }
  let active: object | null = null
  type Node = {disabled:boolean;matches(selector:string):boolean;focus():void}
  const node = (): Node => {
    const button = {disabled:false,matches:(selector:string)=>selector==='button',focus:()=>{active=button}}
    return button
  }
  const overlay = node(), drawer = node(), native = Object.fromEntries(['start','end','pause','resume','cancel','interrupt','retry','settings'].map(op=>[op,node()]))
  const presets = {tars:node(),jarvis:node()}
  const page = {
    hasFocus:()=>true,
    get activeElement(){return active},
    querySelectorAll(selector:string){
      const s=useVoice.getState()
      if(!s.open)return []
      if(selector==='[data-voice-overlay]')return [overlay]
      if(selector==='[data-voice-overlay] [data-voice-settings-drawer]')return s.settingsOpen?[drawer]:[]
      if(selector.includes('data-voice-preset')) {
        if(!s.settingsOpen)return []
        const exact=/data-voice-preset="([a-z]+)"/.exec(selector)?.[1]
        return exact ? [presets[exact as keyof typeof presets]].filter(Boolean):Object.values(presets)
      }
      const id=/data-voice-control="([a-z]+)"/.exec(selector)?.[1]
      const current=['end','settings',...(s.phase==='idle'?['start']:s.phase==='error'?['retry']:s.phase==='paused'?['resume']:s.phase==='listening'?['pause']:s.phase==='thinking'?['pause','cancel']:s.phase==='speaking'?['pause','interrupt']:[])]
      return id&&current.includes(id)?[native[id]]:[]
    },
  }
  useVoice.setState({open:false,phase:'idle',voice:'tars',paused:false,settingsOpen:false,tools:[],transcript:[],start:async()=>forbidden(),retry:async()=>forbidden(),loadConfig:async()=>forbidden(),saveConfig:async()=>forbidden(),setVoice:forbidden,
    togglePause:()=>{calls.pause++;useVoice.setState({phase:'paused',paused:true})},
    interrupt:()=>{calls.interrupt++;useVoice.setState({phase:'listening'})},
    cancel:()=>{calls.cancel++;useVoice.setState({phase:'listening'})},
    end:()=>{calls.end++;useVoice.setState({open:false,phase:'idle',settingsOpen:false,paused:false})},
  })
  try {
    const run = mountedVoiceWindow(page as unknown as Document,()=>true)
    const ask = async (action:VoiceWindowAction, allowed=true) => {
      const r=await run(action,()=>allowed,async()=>{})
      if(r) expect(matchesVoiceWindow(action,{screen:'home',revision:1,visible:true,focus:null,overlay:r.phase==='closed'?null:'voice',selection:null,voice:r})).toBe(true)
      return r
    }
    expect(await ask({kind:'voice-window',op:'open'})).toMatchObject({phase:'idle',status:'applied'})
    expect(await ask({kind:'voice-window',op:'start'})).toMatchObject({status:'human-handoff',phase:'idle'})
    expect(Object.is(active,native.start)).toBe(true)
    useVoice.setState({phase:'listening',tools:[{id:'private-id',name:'private-tool',summary:'private prompt',status:'running'}],transcript:[{id:'private-line',role:'user',text:'private line',final:true}]})
    const status=await ask({kind:'voice-window',op:'status'})
    expect(status?.activity).toEqual(['running'])
    expect(JSON.stringify(status)).not.toContain('private')
    expect(await ask({kind:'voice-window',op:'pause'},false)).toBeUndefined()
    expect(calls.pause).toBe(0)
    expect(await ask({kind:'voice-window',op:'pause'})).toMatchObject({phase:'paused',status:'applied'})
    expect(await ask({kind:'voice-window',op:'resume'})).toMatchObject({phase:'paused',status:'human-handoff'})
    expect(Object.is(active,native.resume)).toBe(true); expect(calls.pause).toBe(1)
    expect(await ask({kind:'voice-window',op:'cancel'})).toBeUndefined()
    useVoice.setState({phase:'thinking',paused:false})
    expect(await ask({kind:'voice-window',op:'cancel'})).toMatchObject({op:'cancel',status:'applied',phase:'listening'})
    useVoice.setState({phase:'speaking'})
    expect(await ask({kind:'voice-window',op:'interrupt'})).toMatchObject({op:'interrupt',status:'applied',phase:'listening'})
    useVoice.setState({phase:'error'})
    expect(await ask({kind:'voice-window',op:'retry'})).toMatchObject({status:'human-handoff',phase:'error'})
    expect(Object.is(active,native.retry)).toBe(true)
    expect(await ask({kind:'voice-window',op:'settings'})).toMatchObject({settings:true,status:'applied'})
    expect(await ask({kind:'voice-window',op:'companion',preset:'jarvis'})).toMatchObject({targetPreset:'jarvis',preset:'tars',status:'human-handoff'})
    expect(Object.is(active,presets.jarvis)).toBe(true)
    expect(await ask({kind:'voice-window',op:'end'})).toMatchObject({phase:'closed',activity:[],controls:[]})
    expect(calls).toEqual({pause:1,interrupt:1,cancel:1,end:1,forbidden:0})
  } finally { useVoice.setState(prior,true) }
})

test('voice settings focus can acknowledge only the committed Settings owner and aborts on takeover', async () => {
  const {createUiDrive} = await import('../src/app/ui-drive.ts')
  type Observation = import('../src/app/ui-drive.ts').UiDriveObservation
  const home={}, settings={}
  let state:Observation={screen:'home',routeKey:'home',owner:home,visible:true,focus:null,overlay:null,selection:null,controls:[]}
  let route='home', takeover=0, changed=()=>{}, calls=0, compete=false
  const drive=createUiDrive({
    observe:()=>state,currentScreen:()=>route,currentRoute:()=>route,navigate:()=>{},
    subscribeView:listener=>{changed=listener;return()=>{}},wait:async()=>{},takeover:()=>takeover,
    focusVoiceSettings:async(action,signal)=>{
      calls++
      route='settings';changed()
      state={...state,screen:'settings',routeKey:'settings',owner:settings};changed()
      if(compete)takeover++
      return {...action,status:signal.aborted?'unavailable':'handoff'}
    },
  })
  try {
    const action={kind:'voice-settings-focus',field:'api-key'} as const
    state={...state,overlay:'voice'}
    expect(await drive.run(action)).toMatchObject({ok:false,error:{code:'unavailable'}})
    expect(calls).toBe(0)
    state={...state,overlay:null}
    expect(await drive.run(action)).toMatchObject({ok:true,view:{screen:'settings',overlay:null,voiceSettingsFocus:{...action,status:'handoff'}}})
    compete=true
    expect(await drive.run({...action,field:'op-ref'})).toMatchObject({ok:false,error:{code:'unavailable'}})
    expect(calls).toBe(2)
  } finally {drive.dispose()}
})
