import { test, expect } from 'bun:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import type { LiveSettingsAction, LiveSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'

const read = {kind:'read-setting', key:'movement'} as const
const open = {kind:'open-settings',section:'sound'} as const
const fixture = (apply: (action: LiveSettingsAction, signal: AbortSignal) => Promise<LiveSettingsReceipt>) => {
  let state: UiDriveObservation = {screen:'home', routeKey:'home', owner:{}, visible:true, focus:null, overlay:null, selection:null, controls:[]}
  let takeover = 0
  const drive = createUiDrive({observe:()=>state, currentScreen:()=>state.screen, currentRoute:()=>state.routeKey!, navigate:()=>{}, subscribeView:()=>()=>{}, wait:async()=>{}, applyLiveSettings:apply, takeover:()=>takeover})
  return {drive, state: (next: Partial<UiDriveObservation>) => {state={...state,...next}}, takeover:()=>{takeover++}}
}

test('settings is private to its request, respects coverage, and open requires mounted focus', async () => {
  let calls = 0
  const f = fixture(async a => {calls++; return a.kind === 'open-settings' ? {status:'applied',section:a.section} : {status:'applied',value:'still'}})
  f.state({overlayStack:['dialog']})
  const blocked = await f.drive.run(read)
  expect(calls).toBe(0)
  expect(blocked.ok && blocked.view.settings?.status).toBe('pending')
  f.state({overlayStack:[]})
  const result = await f.drive.run(open)
  expect(result.ok && result.view.settings?.status).not.toBe('applied')
  f.state({screen:'settings',routeKey:'settings',focus:'screen'})
  const applied = await f.drive.run(open)
  expect(applied.ok && applied.view.settings?.status).toBe('applied')
  const ordinary = await f.drive.run({kind:'state'})
  expect(ordinary.ok && Object.hasOwn(ordinary.view,'settings')).toBe(false)
  f.drive.dispose()
})

test('settings receipt cannot survive an owner replacement or user takeover', async () => {
  const f = fixture(async () => {f.state({owner:{}}); f.takeover(); return {status:'applied',value:'still'}})
  const result = await f.drive.run(read)
  expect(result.ok && result.view.settings?.status).not.toBe('applied')
  f.drive.dispose()
})
