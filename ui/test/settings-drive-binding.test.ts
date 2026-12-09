import { describe, expect, test } from 'bun:test'
import { runSettingsDriveAction } from '../src/app/settings-drive-binding.ts'
import type { LiveSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'

const action = {kind:'refresh-settings',key:'movement',version:'a'.repeat(64)} as const
const before = {screen:'home', visible:true, owner:{}, focus:null as string|null, overlay:null as string|null, overlayStack:[] as string[]}
const result = {status:'applied',version:action.version} as const

describe('renderer settings drive binding', () => {
  test('no invocation for covered or hidden state; never attest application in hidden/covered state afterward', async () => {
    const signal = new AbortController().signal
    let state = {...before}, calls = 0
    const apply = async () => { calls++; return result }
    state.visible = false
    expect((await runSettingsDriveAction(action,signal,()=>state,()=>1,apply))?.settings.status).toBe('unavailable')
    state = {...before,overlayStack:['dialog']}
    expect((await runSettingsDriveAction(action,signal,()=>state,()=>1,apply))?.settings.status).toBe('pending')
    expect(calls).toBe(0)
    state = before
    expect((await runSettingsDriveAction(action,signal,()=>state,()=>1,async()=>{state={...before,visible:false};return result}))?.settings.status).toBe('unavailable')
    state = before
    expect((await runSettingsDriveAction(action,signal,()=>state,()=>1,async()=>{state={...before,overlay:'dialog'};return result}))?.settings.status).toBe('pending')
    state = before
    expect(await runSettingsDriveAction(action,signal,()=>state,()=>2,apply)).toEqual({screen:'settings-preference',revision:2,visible:true,focus:null,overlay:null,selection:null,settings:{kind:'refresh-settings',key:action.key,...result}})
  })
  test('open observes actually focused settings; read exposes only a matching safe scalar', async () => {
    const open = {kind:'open-settings',section:'compute'} as const
    const read = {kind:'read-setting',key:'fontSize'} as const
    const signal = new AbortController().signal
    const readAs = async (value: LiveSettingsReceipt['value']) => runSettingsDriveAction(read,signal,()=>before,()=>1,async()=>({status:'applied',value}))
    expect((await readAs('/private/folder'))?.settings.status).toBe('unavailable')
    expect((await readAs('small'))?.settings).toEqual({...read,status:'applied',value:'small'})
    expect((await runSettingsDriveAction(open,signal,()=>before,()=>1,async()=>({status:'applied',section:open.section})))?.settings.status).toBe('pending')
    expect((await runSettingsDriveAction(open,signal,()=>({...before,screen:'settings',focus:'screen'}),()=>1,async()=>({status:'applied',section:open.section})))?.settings).toEqual({...open,status:'applied'})
    const controller = new AbortController()
    expect((await runSettingsDriveAction(action,controller.signal,()=>before,()=>1,async()=>{controller.abort();return result}))?.settings.status).toBe('unavailable')
  })
})
