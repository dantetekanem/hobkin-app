import { describe, expect, test } from 'bun:test'
import { preferenceWindowObserver } from '../src/ui-preferences-window.ts'

const original = {home:'/home',dataRoot:'/home/data',epoch:'owner-epoch',key:'movement',version:'a'.repeat(64)}
const success = {ok:true, home:original.home, view:{screen:'settings-preference',revision:1,visible:true,focus:null,overlay:null,selection:null,settings:{kind:'refresh-settings',status:'applied',key:original.key,version:original.version}}}

describe('live preference observation after durable save', () => {
  test('only a matching owner/version can attest applied, with no retry', async () => {
    let binding = original, version = original.version, calls = 0, result: unknown = success
    const observe = preferenceWindowObserver({binding:()=>binding, readVersion:()=>version, run:async(action,home)=>{
      calls++
      expect(home).toBe(original.home)
      expect(action).toEqual({kind:'refresh-settings',key:original.key,version:original.version})
      return result
    }})
    expect(await observe(original)).toBe('applied')
    expect(calls).toBe(1)
    version = 'b'.repeat(64)
    expect(await observe(original)).toBe('stale')
    version = original.version
    binding = {...original,epoch:'another'}
    expect(await observe(original)).toBe('stale')
    expect(calls).toBe(1)
    binding = original
    expect(await observe({...original,key:'feedback'})).toBe('unavailable')
    expect(calls).toBe(1)
    result = {...success,view:{...success.view,settings:{...success.view.settings,version:'b'.repeat(64)}}}
    expect(await observe(original)).toBe('unavailable')
    result = {ok:false,error:{code:'no-window'}}
    expect(await observe(original)).toBe('unavailable')
    expect(calls).toBe(3)
  })
  test('recheck binding/version after dispatch and never equate receipt with storage', async () => {
    let binding = original, version = original.version
    const observe = preferenceWindowObserver({binding:()=>binding, readVersion:()=>version, run:async()=>{
      version = 'b'.repeat(64)
      return success
    }})
    expect(await observe(original)).toBe('stale')
    version = original.version
    const switched = preferenceWindowObserver({binding:()=>binding, readVersion:()=>version, run:async()=>{
      binding = {...original,home:'/elsewhere'}
      return success
    }})
    expect(await switched(original)).toBe('stale')
    binding = original
    const pending = preferenceWindowObserver({binding:()=>binding, readVersion:()=>version, run:async()=>({...success,view:{screen:'unavailable',revision:1,visible:false,focus:null,overlay:null,selection:null,settings:{kind:'refresh-settings',status:'pending',key:original.key}}})})
    expect(await pending(original)).toBe('pending')
  })
})
