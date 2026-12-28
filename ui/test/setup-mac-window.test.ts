import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseSetupMacArgs, isSetupMacAction, matchesSetupMacView } from 'hobkin/src/cli/setup-mac-contract.mjs'
import { openSetupMac, bindSetupMacRecord } from '../src/app/setup-mac-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import type { SetupNeed } from '#shared/protocol/setup.ts'

const need: SetupNeed = { id:'git', group:'code', name:'git', neededBy:'Work', found:false, version:null, problem:'Missing', fix:{kind:'install-program',name:'git',says:'Install tools',byHand:'xcode-select --install'} }
const parsed = (...args:string[]) => { const p=parseSetupMacArgs(args); assert.ok(p); return p.action }
const observation = {visible:true,overlay:'setup',overlayStack:['setup'],screen:'home',routeKey:'home',owner:null,focus:null,selection:null,controls:[]} as UiDriveObservation
function mount(initial = need) {
  let active:unknown=null, clicks=0, shown=true, offered:'needs'|'pi'|'launcher'='needs'
  const elem=(attrs:Record<string,string>, click=()=>{})=>{const node={attrs,isConnected:true,disabled:false,getAttribute:(key:string)=>attrs[key]??null,matches:()=>node.disabled,focus:()=>{active=node},click};return node}
  const node=elem({});const review=elem({});const button=elem({'data-setup-mac-remedy':initial.id,'data-setup-mac-control':'install'},()=>assert.fail('install clicked'))
  const look=elem({'data-setup-mac-control':'look-again'},()=>{clicks++})
  const launcher=elem({},()=>assert.fail('launcher clicked'))
  const pi=elem({'data-setup-mac-pi-control':'retry'},()=>assert.fail('retry clicked'))
  const root={...node,querySelectorAll:(s:string)=>s==='[data-setup-mac-review]'&&offered==='needs'?[review]:s==='[data-setup-mac-launcher]'&&offered==='launcher'?[launcher]:s==='[data-setup-mac-pi-control]'&&offered==='pi'?[pi]:[]}
  Object.assign(review,{querySelectorAll:(s:string)=>s==='[data-setup-mac-remedy]'?[button]:s==='[data-setup-mac-control]'?[look]:[]})
  const page={querySelectorAll:()=>shown?[root]:[],get activeElement(){return active}} as unknown as Document
  const record=(needs:SetupNeed[]|null,reading=false,failed=false,opened=new Set<string>())=>bindSetupMacRecord(review as unknown as HTMLElement,{needs,reading,busy:false,failed,opened})
  let unbind=record([initial]);const set=(needs:SetupNeed[]|null,reading=false,failed=false,opened=new Set<string>())=>{unbind();unbind=record(needs,reading,failed,opened)}
  return {open:(...args:string[])=>openSetupMac(parsed(...args),observation,page,()=>true,()=>true),set,hide:()=>{shown=false},clicks:()=>clicks,offer:(next:typeof offered)=>{offered=next},fallback:()=>{button.attrs['data-setup-mac-control']='copy'},disable:()=>{button.disabled=true}}
}

test('closed grammar distinguishes a passive observation, explicit measurement and human handoff',()=>{
  assert.equal(isSetupMacAction(parsed('needs')),true)
  assert.deepEqual(parsed('--check-mac'),{kind:'setup-mac-window',op:'focus'})
  assert.equal(parseSetupMacArgs(['other']),undefined)
  for(const args of [['needs','install','git'],['needs','remedy','unknown'],['needs','remedy','git','--json','--json'],['launcher','save','program'],['--check-mac','--install']])assert.throws(()=>parseSetupMacArgs(args))
})

test('passive record does not measure; remedy only focuses; recheck attests a new result',()=>{
  const m=mount();const receipt=m.open('needs')?.(observation);assert.equal(receipt?.effect,'recorded');assert.equal(receipt?.rows?.[0]?.id,'git');assert.equal(m.clicks(),0)
  const remedy=m.open('needs','remedy','git')?.(observation);assert.equal(remedy?.effect,'awaiting-human');assert.equal(remedy?.control,'install');assert.equal(m.clicks(),0)
  const landing=m.open('needs','recheck');assert.equal(m.clicks(),1);assert.equal(landing?.(observation),undefined)
  m.set([need],true);assert.equal(landing?.(observation),undefined)
  m.set([{...need,found:true,fix:null,problem:null}]);const measured=landing?.(observation);assert.equal(measured?.effect,'measured');assert.equal(measured?.rows?.[0]?.found,true)
  assert.equal(m.open('needs','remedy','git'),undefined)
  const view={screen:'setup',revision:0,visible:true,focus:null,overlay:'setup',selection:null,overlayStack:['setup'],setupMac:measured};assert.equal(matchesSetupMacView(parsed('needs','recheck'),view),true);assert.equal(matchesSetupMacView(parsed('needs'),view),false)
  m.hide();assert.equal(landing?.(observation),undefined)
})

test('optional Hex is readable before, during and after install; the CLI can only focus its install control', () => {
  const action = parsed('needs')
  const hex: SetupNeed = { ...need, id: 'hex', name: 'Hex', group: 'optional', fix: { kind: 'install', what: 'hex' } }
  const m = mount(hex)
  assert.equal(m.open('needs', 'remedy', 'hex')?.(observation)?.effect, 'awaiting-human')
  for (const row of [hex, { ...hex, fix: null }, { ...hex, found: true, fix: null }]) {
    m.set([row])
    const view = { screen: 'setup', revision: 0, visible: true, focus: null, overlay: 'setup', selection: null, overlayStack: ['setup'], setupMac: m.open('needs')?.(observation) }
    assert.equal(matchesSetupMacView(action, view), true)
  }
  assert.equal(m.open('needs', 'remedy', 'hex'), undefined)
  assert.throws(() => parseSetupMacArgs(['needs', 'install', 'hex']))
  assert.equal(m.clicks(), 0)
})

test('fallback, launcher and Pi handoffs confirm only the exact offered control',()=>{
  const m=mount();m.set([need],false,false,new Set(['git']))
  assert.equal(m.open('needs','remedy','git')?.(observation)?.control,'look-again')
  m.set([need]);m.fallback()
  assert.equal(m.open('needs','remedy','git')?.(observation)?.control,'copy')
  m.disable();assert.equal(m.open('needs','remedy','git'),undefined)
  assert.equal(m.open('launcher'),undefined);m.offer('launcher')
  assert.equal(m.open('launcher')?.(observation)?.effect,'awaiting-human')
  m.offer('pi');assert.equal(m.open('pi','install'),undefined)
  const retry=m.open('pi','retry');assert.equal(retry?.(observation)?.control,'retry')
  assert.equal(retry?.({...observation,overlayStack:['setup','dialog']}),undefined)
  assert.equal(m.clicks(),0)
})

test('a failed read, busy or covered review never attests a measurement',()=>{
  const m=mount(), landing=m.open('needs','recheck');assert.ok(landing)
  m.set([{...need}],false,true)
  assert.equal(landing(observation),undefined)
  m.set([need],true);assert.equal(m.open('needs','recheck'),undefined)
  m.set([need]);assert.equal(m.open('needs')?.({...observation,overlayStack:['setup','dialog']}),undefined)
  assert.equal(matchesSetupMacView(parsed('needs'),{screen:'setup',revision:0,visible:true,focus:null,overlay:'setup',selection:null,overlayStack:['setup'],setupMac:{action:parsed('needs'),effect:'recorded',rows:[{id:'git',group:'code',found:true,fix:'install',command:'arbitrary'}]}}),false)
})
