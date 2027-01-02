import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ComponentProps } from 'react'
import { mountView, readViews, stillMotion } from './view-draws.ts'
import { observeSetupSignin } from '../src/app/setup-signin-focus.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'
import { canUseModel, type HostState } from '../src/lib/host/state.ts'
import type { FirstModelsNote } from '../src/features/signin/first-models.ts'

const state:Pick<HostState,'home'|'epoch'|'model'|'link'|'signIn'|'models'>={home:'/fixture',epoch:1,model:'live',link:'open',signIn:{status:'signing-in',provider:'fixture',authUrl:'https://example.invalid/private-code',lines:['private instructions']},models:null}
let note:FirstModelsNote={state:'idle'}
let setupOpened = 0
const effects={start:0,answer:0,cancel:0,browser:0,save:0}
readViews({
  'motion/react':{motion:stillMotion,AnimatePresence:({children}:{children:unknown})=>children},
  'app/stops.ts':{useStops(){}},
  'features/onboarding/store.ts':{useSetup:(pick:(s:{openSetup:()=>void})=>unknown)=>pick({openSetup:()=>{setupOpened++}})},
  'avatar/Hob.tsx':{Hob:()=>null},
  'components/ui/button.tsx':{Button:(props:ComponentProps<'button'>)=>createElement('button',props)},
  'lib/host/index.ts':{
    useHost:(pick:(s:typeof state)=>unknown)=>pick(state),
    useModels:()=>({ ...(state.models ?? {providers:[{id:'fixture',name:'Private account'}],models:[{provider:'fixture',name:'Unused option',id:'unused',thinking:['high']}] }), ready:canUseModel(state) }),
    runCommand:async (name:string)=>{if(name==='signin.start')effects.start++;if(name==='signin.answer')effects.answer++;if(name==='signin.cancel')effects.cancel++},
  },
  'features/signin/first-models.ts':{useFirstModelsNote:(pick:(s:FirstModelsNote)=>unknown)=>pick(note),readFirstModelsNote:()=>{effects.save++}},
})
const {SignInScreen}=await import('../src/features/signin/SignInScreen.tsx')

test('an upgraded home without Pi can reopen setup instead of facing an empty provider list', async () => {
  const before = state.signIn
  state.signIn = { status: 'signed-out' }
  state.models = { providers: [], models: [], piMissing: true }
  const view = await mountView(() => createElement<{ face?: boolean }>(SignInScreen, { face: false }))
  try {
    const open = view.container.querySelectorAll('button').find(button => button.textContent === 'Open setup')
    assert.ok(open)
    assert.equal(setupOpened, 0)
    open.click()
    assert.equal(setupOpened, 1)
    assert.equal(effects.start, 0)
  } finally {
    state.signIn = before
    state.models = null
    await view.unmount()
  }
})

test('real sign-in screen mounts exact Cancel and Go on controls; native handoff never activates them',async()=>{
  const observation:UiDriveObservation={screen:'connect',visible:true,owner:null,focus:null,selection:null,overlay:null,overlayStack:[],controls:[]}
  for(const control of ['cancel','first-model-go-on'] as const){
    if(control==='first-model-go-on'){
      state.signIn={status:'signed-in'}
      // The actual caption is native only. Neither model names nor account labels enter receipts.
      const pick={model:'fixture/m',name:'Private model',effort:'medium'} as const
      note={state:'said',set:{set:true,provider:{id:'fixture',name:'Private account'},lead:pick,checks:pick,tiers:{fast:pick,mid:pick,high:pick,max:pick}}}
    }
    const view=await mountView(()=>createElement<{face?:boolean}>(SignInScreen,{face:false}))
    try {
      const surface=view.container.querySelector('[data-setup-signin-surface]');assert.ok(surface)
      if (control === 'first-model-go-on') assert.match(surface.querySelector('details')!.textContent, /Unused option/)
      const findControls=(root:typeof surface):NonNullable<typeof surface>[]=>root.childNodes.flatMap(node=>[...(node.dataset.setupSigninControl?[node]:[]),...findControls(node)])
      const controls=findControls(surface)
      const button=controls.find(node=>node.dataset.setupSigninControl===control);assert.ok(button)
      const link=controls.find(node=>node.dataset.setupSigninControl==='reopen-link')
      if(link)link.click=()=>{effects.browser++}
      let focused:unknown
      button.focus=()=>{focused=button}
      Object.assign(surface,{querySelectorAll:()=>controls})
      const page={hasFocus:()=>true,querySelectorAll:()=>[surface],get activeElement(){return focused}} as unknown as Document
      const inspect=()=>observeSetupSignin({kind:'setup-signin-window',op:'controls'},observation,page,()=>true,()=>true,()=>state,()=>({run:1,open:false}))?.(observation)
      const offer=inspect();assert.ok(offer&&typeof offer==='object'&&offer.op==='controls')
      assert.ok(offer.controls.includes(control));assert.doesNotMatch(JSON.stringify(offer),/private/i)
      const action={kind:'setup-signin-window',op:'focus',control,offer:offer.offer} as const
      const land=observeSetupSignin(action,observation,page,()=>true,()=>true,()=>state,()=>({run:1,open:false}));assert.ok(land)
      assert.deepEqual(land(observation),{op:'focus',control,offer:offer.offer,outcome:'awaiting-human'})
      assert.equal(focused,button)
      assert.deepEqual(effects,{start:0,answer:0,cancel:0,browser:0,save:0})
    }finally{await view.unmount()}
  }
})
