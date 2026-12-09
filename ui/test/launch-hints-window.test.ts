import { expect, test } from 'bun:test'
import { mountedLaunchHints } from '../src/features/hobkins/operator-launch-hints.ts'
import { mountedPage } from './mounted-page-fixture.ts'
import type { MountedLaunchHint } from 'hobkin/src/cli/launch-defaults-projection.mjs'

const hint: MountedLaunchHint = {form:'chat',engine:'tier',tier:'mid',folder:'project',machine:'local',subagents:'named',workspace:'absent',source:'project',admission:'not observed'}

test('launch read certifies only the exact mounted current-epoch form', async () => {
  const page = mountedPage()
  let current = true
  const attrs = {'data-launch-hints':JSON.stringify(hint),'data-launch-hints-epoch':'5'}
  const add = () => page.mark('fixture','form',attrs)
  const read = (key:'newHobkin'|'lastCompute'='newHobkin') => mountedLaunchHints(page.document,key,5,()=>true,()=>current)
  expect(await read()).toEqual({status:'unavailable'})
  const form = add()
  expect(await read()).toEqual({status:'applied',value:hint})
  const replacing = read()
  form.isConnected=false
  const replacement = add()
  expect(await replacing).toEqual({status:'stale'})
  const changing = read()
  replacement.attrs.set('data-launch-hints',JSON.stringify({...hint,tier:'max'}))
  expect(await changing).toEqual({status:'stale'})
  const other = add()
  expect(await read()).toEqual({status:'unavailable'})
  replacement.isConnected=false
  const staleEpoch = read();other.attrs.set('data-launch-hints-epoch','6')
  expect(await staleEpoch).toEqual({status:'stale'})
  expect(await read()).toEqual({status:'unavailable'})
  other.attrs.set('data-launch-hints-epoch','5')
  other.attrs.set('data-launch-hints',JSON.stringify({...hint,form:'ludicrous',engine:'ludicrous',tier:50}))
  expect(await read()).toEqual({status:'unavailable'})
  expect((await read('lastCompute')).status).toBe('applied')
  const disconnected = read('lastCompute');current=false
  expect(await disconnected).toEqual({status:'stale'})
})
