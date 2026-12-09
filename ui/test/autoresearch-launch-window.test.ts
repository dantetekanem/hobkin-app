import { expect, test } from 'bun:test'
import { createUiDrive, type UiDriveObservation } from '../src/app/ui-drive.ts'
import { isUiDriveAction, isUiDriveView } from '#shared/protocol/ui-drive.ts'
const request = {kind:'autoresearch-launch',project:'app',tier:'mid',goal:'Reduce build time'} as const
function fixture(covered = false) {
  let observed: UiDriveObservation = {screen:'home',routeKey:'home',owner:{},visible:true,focus:null,overlay:covered?'dialog':null,selection:null,controls:[]}
  let preparations = 0
  const drive=createUiDrive({observe:()=>observed,currentScreen:()=> 'home',navigate:()=>{throw Error('must not navigate')},subscribeView:()=>()=>{},wait:async()=>{},prepareAutoresearch:async(action,mayAct)=>{
    preparations++
    if(!mayAct())return
    observed={...observed,overlay:'dialog',overlayStack:['dialog']}
    return ()=>({project:action.project,tier:action.tier,cwd:'/checkout'})
  }})
  return {drive,preparations:()=>preparations}
}
test('native launch only prepares exact dialog, and refuses protected surfaces', async()=>{
  expect(isUiDriveAction(request)).toBe(true)
  expect(isUiDriveAction({...request,approved:true})).toBe(false)
  const f=fixture(), result=await f.drive.run(request)
  expect(result).toMatchObject({ok:true,view:{overlay:'dialog',autoresearchLaunch:{project:'app',tier:'mid',cwd:'/checkout'}}})
  if(result.ok)expect(isUiDriveView(result.view)).toBe(true)
  expect(f.preparations()).toBe(1)
  const g=fixture(true)
  expect(await g.drive.run(request)).toMatchObject({ok:false,error:{code:'unavailable'}})
  expect(g.preparations()).toBe(0)
})

import { focusPreparedAutoresearch } from '../src/features/hobkins/operator-launch.ts'
import { mountedPage } from './mounted-page-fixture.ts'

test('actual native focus selector refuses unmounted, disabled and changed targets; never clicks Start',()=>{
  const p=mountedPage(), form=p.mark('native-form','form',{'data-autoresearch-launch':'app','data-autoresearch-tier':'mid','data-autoresearch-cwd':'/checkout'})
  const start=p.element({autoresearchStart:'true'});let clicks=0
  Object.assign(start,{click:()=>clicks++})
  form.selectors.set('button[data-autoresearch-start]',start)
  const draft={...request,cwd:'/checkout',pin:'a'.repeat(64),home:'/fixture',epoch:1}
  const focus=()=>focusPreparedAutoresearch(p.document,draft,node=>!!node?.isConnected,()=>true)
  expect(focus()).toEqual({project:'app',tier:'mid',cwd:'/checkout'})
  expect(p.document.activeElement).toBe(start as unknown as Element)
  start.disabled=true;expect(focus()).toBeUndefined();start.disabled=false
  form.attrs.set('data-autoresearch-cwd','~');expect(focus()).toBeUndefined()
  form.attrs.set('data-autoresearch-cwd','/checkout');start.isConnected=false;expect(focus()).toBeUndefined()
  expect(clicks).toBe(0)
})
