import { providerObservation, setupSigninControls, type SetupSigninControl, type SetupSigninAction, type SetupSigninReceipt } from 'hobkin/src/cli/setup-signin-contract.mjs'
import type { HostState } from '@/lib/host/state.ts'
import type { UiDriveObservation } from './ui-drive.ts'

type SigninHost = Pick<HostState,'home'|'epoch'|'link'|'model'|'models'|'signIn'> & Partial<Pick<HostState,'owner'>>
type SetupSeat = {open:boolean;run:number}

type Landing = (next: UiDriveObservation) => SetupSigninReceipt | 'pending' | 'unavailable'
const setupOnly=(o:UiDriveObservation)=>o.visible&&!o.surface&&o.overlay==='setup'&&o.overlayStack?.length===1&&o.overlayStack[0]==='setup'
const connectOnly=(o:UiDriveObservation)=>o.visible&&!o.surface&&o.screen==='connect'&&!o.overlay&&!o.overlayStack?.length

type ControlOffer = { owner:object|null; routeKey:string|undefined; token:string; valid:()=>boolean; nodes:Map<SetupSigninControl,HTMLElement>; revoke:()=>void }
const offers=new WeakMap<Document,ControlOffer>()

/** A single-use, local offer of actual focusable built-in controls. No DOM text, href, input,
 * prompt option or credentials are read. A step mutation invalidates even a restored form. */
function observeControls(action:Extract<SetupSigninAction,{op:'controls'|'focus'}>,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,current:()=>boolean,readHost:()=>SigninHost,readSetup:()=>SetupSeat):Landing|undefined {
  const initial={...readHost()}, seat={...readSetup()}
  const validSurface=setupOnly(before)?'account':connectOnly(before)?'connect':null
  if(!validSurface||!page.hasFocus())return
  const sameSurface=(next:UiDriveObservation)=>next.owner===before.owner&&next.routeKey===before.routeKey&&readSetup().run===seat.run&&(validSurface==='account'?setupOnly(next)&&readSetup().open:connectOnly(next)&&!readSetup().open)
  const root=()=>{
    const matches=[...page.querySelectorAll<HTMLElement>('[data-setup-signin-surface]')].filter(n=>n.dataset.setupSigninSurface===validSurface||validSurface==='connect'&&n.dataset.setupSigninSurface==='first-model-note')
    return matches.length===1?matches[0]:undefined
  }
  const original=root()
  if(!original)return
  const marker=original.dataset.setupSigninSurface
  const ready=(n:HTMLElement)=>n.isConnected&&present(n)&&!n.matches(':disabled,[aria-disabled=true],[aria-busy=true],[data-disabled]')
  const nodes=()=>{
    const eligible=new Map<SetupSigninControl,HTMLElement>()
    const mounted=[...original.querySelectorAll<HTMLElement>('button[data-setup-signin-control],a[data-setup-signin-control]')]
    for(const control of setupSigninControls){
      const signingIn=readHost().signIn.status==='signing-in'
      if(marker==='first-model-note'?control!=='first-model-go-on':signingIn?!['cancel','reopen-link','prompt-finish'].includes(control):!control.startsWith('keychain-'))continue
      const candidates=mounted.filter(n=>n.dataset.setupSigninControl===control&&(!control.startsWith('keychain-')||n.closest('[data-setup-key-help-open]')?.getAttribute('data-setup-key-help-open')==='true'))
      if(candidates.length===1&&ready(candidates[0]!))eligible.set(control,candidates[0]!)
    }
    return eligible
  }
  const snapshot=nodes()
  const unchanged=()=>{
    const host=readHost(), now=nodes()
    return page.hasFocus()&&root()===original&&original.dataset.setupSigninSurface===marker&&readSetup().run===seat.run&&readSetup().open===seat.open&&host.home===initial.home&&host.epoch===initial.epoch&&host.link===initial.link&&host.model===initial.model&&host.owner===initial.owner&&host.signIn===initial.signIn&&now.size===snapshot.size&&[...snapshot].every(([control,node])=>now.get(control)===node)
  }
  if(action.op==='controls'){
    offers.get(page)?.revoke()
    return next=>{
      if(!current()||!sameSurface(next)||!unchanged())return 'unavailable'
      const token=crypto.randomUUID().replaceAll('-','')
      let invalid=false
      const deadline=Date.now()+30_000
      const observer=typeof MutationObserver==='undefined'?undefined:new MutationObserver(()=>revoke())
      const revoke=()=>{invalid=true;observer?.disconnect();original.removeEventListener?.('input',revoke,true);if(offers.get(page)?.token===token)offers.delete(page)}
      original.addEventListener?.('input',revoke,true)
      observer?.observe(original,{subtree:true,childList:true,attributes:true,attributeFilter:['data-setup-signin-control','data-setup-signin-surface','data-setup-key-help-open','disabled','aria-disabled','aria-busy','data-disabled']})
      const valid=()=>{if(invalid||Date.now()>=deadline||observer?.takeRecords().length||!unchanged()){revoke();return false}return true}
      offers.set(page,{owner:before.owner,routeKey:before.routeKey,token,valid,nodes:snapshot,revoke})
      return {op:'controls',offer:token,controls:[...snapshot.keys()]}
    }
  }
  const offer=offers.get(page)
  const node=offer?.nodes.get(action.control)
  if(!offer||offer.owner!==before.owner||offer.routeKey!==before.routeKey||offer.token!==action.offer||!node||!offer.valid()||snapshot.get(action.control)!==node)return
  return next=>{
    if(!current()||!sameSurface(next)||!unchanged()||!offer.valid()||offers.get(page)!==offer)return 'unavailable'
    offer.revoke()
    node.scrollIntoView({block:'nearest',inline:'nearest'})
    if(!current()||!unchanged()||!ready(node))return 'unavailable'
    node.focus({preventScroll:true})
    return current()&&unchanged()&&page.activeElement===node?{op:'focus',control:action.control,offer:action.offer,outcome:'awaiting-human'}:'unavailable'
  }
}

/** Provider reads use the already published native models slice. Focus only a reviewed control;
 * the existing provider connection route alone may click the account panel's non-authentication API-key-list disclosure. */
export function observeSetupSignin(action:SetupSigninAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean,readHost:()=>SigninHost,readSetup:()=>SetupSeat):Landing|undefined {
  const {home,epoch,link,model}=readHost(),{run}=readSetup()
  const current=()=>{const now=readHost();return mayAct()&&link==='open'&&now.link==='open'&&!!home&&now.home===home&&now.epoch===epoch&&model==='live'&&now.model==='live'}
  if(!current()||!before.visible)return
  if(action.op==='controls'||action.op==='focus')return observeControls(action,before,page,present,current,readHost,readSetup)
  if(action.op!=='connect') return next=>{
    if(!current()||!next.visible)return 'unavailable'
    const providers=providerObservation(readHost().models)
    if(!providers)return 'unavailable'
    if(action.op==='list')return {op:'list',source:'host-observed',providers}
    const named=providers.filter(provider=>provider.id===action.provider)
    return named.length===1?{op:'status',source:'host-observed',provider:action.provider,providers:named}:'unavailable'
  }
  const available=()=>{
    const now=readHost(),matches=providerObservation(now.models)?.filter(p=>p.id===action.provider)
    return now.signIn.status!=='signing-in' && matches?.length===1 && matches[0]?.routes.includes(action.route)
  }
  const validSurface=setupOnly(before)?'account':connectOnly(before)?'connect':null
  if(!validSurface||!available()||!page.hasFocus())return
  const sameSurface=(o:UiDriveObservation)=>validSurface==='account'?setupOnly(o)&&readSetup().open&&readSetup().run===run:connectOnly(o)&&!readSetup().open
  const root=()=>{
    const matches=[...page.querySelectorAll<HTMLElement>('[data-setup-signin-surface]')].filter(n=>n.dataset.setupSigninSurface===validSurface)
    return matches.length===1?matches[0]:undefined
  }
  const original=root()
  if(!original)return
  const target=()=>{
    const matches=[...original.querySelectorAll<HTMLButtonElement>('button[data-setup-provider][data-setup-provider-route]')].filter(n=>n.dataset.setupProvider===action.provider&&n.dataset.setupProviderRoute===action.route)
    return matches.length===1?matches[0]:undefined
  }
  const ready=(n:HTMLElement|undefined):n is HTMLElement=>!!n&&n.isConnected&&present(n)&&!n.matches(':disabled,[aria-disabled=true],[aria-busy=true],[data-disabled]')
  const toggles=()=>[...original.querySelectorAll<HTMLButtonElement>('button[data-setup-api-key-list-toggle]')]
  let node=target(),revealed=false
  // Only onboarding collapses the key list: reveal its native list before focusing a named key control.
  // No other missing target may be navigated through this adapter.
  const toggle=!node&&validSurface==='account'&&action.route==='api-key'&&toggles().length===1?toggles()[0]:undefined
  if(node?(!node.isConnected||node.disabled):(!ready(toggle)||toggle.getAttribute('aria-expanded')!=='false'))return
  return next=>{
    if(!current()||!sameSurface(next)||root()!==original||!available()||!page.hasFocus())return 'unavailable'
    if(!node&&toggle){
      if(toggles().length!==1||toggles()[0]!==toggle||!ready(toggle))return 'unavailable'
      if(!revealed){
        if(target()||toggle.getAttribute('aria-expanded')!=='false')return 'unavailable'
        toggle.click()
        revealed=true
        return 'pending'
      }
      if(toggle.getAttribute('aria-expanded')!=='true')return 'pending'
      node=target()
      if(!node)return 'pending'
    }
    if(!node||target()!==node||!node.isConnected||node.disabled)return 'unavailable'
    // Native focus scrolls the reviewed control into view. It cannot trigger a sign-in.
    node.scrollIntoView({block:'nearest',inline:'nearest'})
    if(!ready(node)||!current()||target()!==node)return 'unavailable'
    node.focus({preventScroll:true})
    return current()&&available()&&root()===original&&target()===node&&ready(node)&&page.activeElement===node?{op:'connect',provider:action.provider,route:action.route,outcome:'awaiting-human'}:'unavailable'
  }
}
