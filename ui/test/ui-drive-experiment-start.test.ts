import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { ExperimentStartAction } from 'hobkin/src/cli/experiment-start-contract.mjs'
import { mountedPage } from './mounted-page-fixture.ts'
import { mountedChat } from '../src/app/chat-window.ts'
import { experimentForms } from '../src/features/autoresearch/experiment-window.ts'
import { hostStore } from '../src/lib/host/client.ts'
import { initialHostState, type HostState } from '../src/lib/host/state.ts'

const id='abcdef01', target=`durable:${id}`, fromRun=`hobkin:${id}:2`, revision='a'.repeat(40), cwd='/fixture/worktree'
const action:ExperimentStartAction={kind:'chat-window',op:'experiment-handoff',target,fromRun,project:'app',task:'Exact goal.'}
const before:UiDriveObservation={owner:{},routeKey:'fixture',screen:'agent',visible:true,focus:null,overlay:null,selection:target,controls:[]}

test('only a matching mounted Start form can stage and focus its existing button; the driver never clicks it',async()=>{
  const old=hostStore.getState()
  const page=mountedPage();const form=page.mark('experiment','region',{'data-experiment-form':id,'data-experiment-run':fromRun})
  page.mark('input','textbox',{'data-chat-draft-target':target,'data-chat-draft-writable':'true'})
  const select=Object.assign(page.element(),{value:''}),goal=Object.assign(page.element(),{value:''}),button=Object.assign(page.element({experimentStart:'true'}),{click:()=>{throw Error('driver cannot click')}})
  form.selectors.set('select',select);form.selectors.set('textarea',goal);form.selectors.set('button[data-experiment-start="true"]',button)
  let stages=0,approve:(()=>boolean)|undefined
  experimentForms.set(form as unknown as HTMLElement,{stage:async (requested,mayAct,ownerCurrent)=>{
    assert.ok(mayAct());assert.deepEqual(requested,action);stages++;approve=ownerCurrent
    form.attrs.set('data-experiment-checkout',cwd);form.attrs.set('data-experiment-revision',revision);select.value=action.project;goal.value=action.task
    return {fromRun,project:action.project,cwd,revision}
  }})
  const hobkin={id,mode:'autoresearch',state:'waiting',turns:2,run:null} as HobkinSummary
  hostStore.setState({...initialHostState,link:'open',owner:{state:'live'} as HostState['owner'],home:'/fixture/home',epoch:1,snapshotReady:true,snapshot:{connection:'connected',hobkins:[hobkin]}},true)
  try {
    const open=mountedChat(page.document,element=>!!element,()=>true)
    const wrong=open({...action,fromRun:'old-turn'},before,()=>true)
    assert.equal(wrong?.(before),'unavailable');assert.equal(stages,0)
    const landing=open(action,before,()=>true)!;assert.equal(landing(before),'pending');await Promise.resolve()
    const receipt=landing(before);assert.ok(typeof receipt==='object');assert.equal(receipt.handoff,'start-in-window');assert.equal(receipt.noEffect,true);assert.equal(receipt.experiment?.cwd,cwd);assert.equal(page.document.activeElement,button as unknown as HTMLElement);assert.equal(stages,1);assert.ok(approve?.())
    hostStore.setState({epoch:2});assert.equal(approve?.(),false);assert.equal(landing(before),'unavailable')
  } finally {hostStore.setState(old,true)}
})
