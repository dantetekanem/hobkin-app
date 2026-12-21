import type { UiDriveShellAction } from '#shared/protocol/ui-drive.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useSettings } from '@/features/settings/store.ts'
import { useReportReply } from '@/features/reports/reply.ts'
import { quotesOf,useQuotes } from '@/features/selection/quotes.ts'
import { currentMenuIndicator } from '@/integration/committed-menu-indicator.ts'
import { nativeMenuEvidence, type NativeMenuEvidence } from './native-menu-evidence.ts'
import { currentMemoryMenuTrigger } from './memory-window-drive.ts'
import type { Control, ShellLanding, UiDriveObservation } from './ui-drive.ts'

type Drawn = (node: Element | null | undefined) => node is HTMLElement
type Reachable = (node: HTMLElement, disabledPresentation?: boolean) => boolean
type Trigger = Extract<NativeMenuEvidence,{kind:'trigger'}>
const triggerMarker = '[data-native-menu-trigger]'
const popupMarker = '[data-native-menu-popup][data-open]:not([data-closed])'
const itemMarker = '[data-native-menu-item]'
const safeLabel = (text: string) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 128)
const disabled = (node: HTMLElement) => node.matches(':disabled,[aria-disabled="true"],[data-disabled]')
const roots = '[data-active-canvas-screen] [data-screen-menu], [data-chat-side] [data-agents-dock], [data-ui-drive-content]'
const nativeRowScreens=new Set(['actions','reviews','work','review','memory'])
const cleanComposer=()=>{
  const {draft,outbox}=useChat.getState()
  return draft.place==='input'&&!draft.leaving&&!draft.text&&!draft.attachments.length&&!draft.from&&!outbox.entries.length&&!useReportReply.getState().report&&!quotesOf(useQuotes.getState(),'main').length
}
const eligibleStack = (obs: UiDriveObservation) => obs.overlay === 'menu' && obs.overlayStack?.[0] === 'menu' && obs.overlayStack.slice(1).every(layer=>layer==='submenu')
const triggerOf = (node:HTMLElement) => {
  const evidence=nativeMenuEvidence(node)
  return evidence?.kind==='trigger'&&node.getAttribute('data-native-menu-trigger')===evidence.id&&node.getAttribute('data-native-menu-method')===evidence.method?evidence:undefined
}
const popupId = (node:HTMLElement) => {
  const evidence=nativeMenuEvidence(node)
  return evidence?.kind==='popup'&&node.getAttribute('data-native-menu-popup')===evidence.id?evidence.id:undefined
}
const validStatus=(node:HTMLElement,evidence:Trigger)=> {
  if(evidence.method!=='status')return true
  const id=node.dataset.uiDriveIntegration,screen=node.dataset.uiDriveIntegrationTab,nav=node.closest<HTMLElement>('nav[aria-label="Screens"]')
  return Boolean(id&&screen&&nav&&!useSettings.getState().screensOutOfMenu.includes(screen)&&currentMenuIndicator(id,screen,node,nav))
}

/** Only enrolled native shell controls: no generic role/label lookup, no execution of contributed callbacks. */
export function createContextMenuWindow(page: Document, drawn: Drawn, reachable: Reachable) {
  let seat: {trigger:HTMLElement;route:string|undefined;owner:object;id:string;version?:string;seen:boolean}|undefined
  const reset = () => { seat = undefined }
  const withinSeat = (node: HTMLElement, obs: UiDriveObservation) => {
    const area = node.closest<HTMLElement>(roots)
    return !!area && (area.matches('[data-screen-menu], [data-agents-dock]') || area === obs.owner&&nativeRowScreens.has(obs.screen)&&(obs.screen!=='memory'||currentMemoryMenuTrigger(node,area,obs.overlay==='menu')))
  }
  const marked = (selector:string) => [...(page.querySelectorAll?.<HTMLElement>(selector)??[])]
  const eligibleTriggers=(obs:UiDriveObservation,exposed:boolean)=>marked(triggerMarker).flatMap(node=>{
    const evidence=triggerOf(node)
    return evidence&&node.isConnected&&withinSeat(node,obs)&&validStatus(node,evidence)&&(!exposed||drawn(node)&&reachable(node,disabled(node)))?[{node,evidence}]:[]
  })
  const uniqueTrigger = (obs:UiDriveObservation,id:string,exposed:boolean) => {
    const matches=eligibleTriggers(obs,exposed).filter(row=>row.evidence.id===id)
    return matches.length===1?matches[0]!.node:undefined
  }
  function popup(obs:UiDriveObservation, adopt=false) {
    if(!obs.visible||!obs.owner||!eligibleStack(obs))return
    const stack=obs.overlayStack!
    const nodes=marked(popupMarker).filter(node=>drawn(node))
    // A competing role menu may not yet have committed an overlay marker. Never claim the lower pane.
    if(marked('[role="menu"], [role="listbox"], [role="dialog"], [role="alertdialog"], dialog[open]').some(node=>!nodes.includes(node)&&!node.matches('[data-agents-dock]')&&drawn(node)))return
    const ids=nodes.map(popupId)
    if (nodes.length!==stack.length||!ids[0]||ids.some(id=>id!==ids[0]))return
    const id=ids[0]
    const trigger=uniqueTrigger(obs,id,false),evidence=trigger&&triggerOf(trigger)
    if(!trigger||!evidence)return
    if(!seat&&adopt)seat={trigger,owner:obs.owner,route:obs.routeKey,id,version:evidence.version,seen:false}
    if(!seat||seat.trigger!==trigger||seat.route!==obs.routeKey||seat.owner!==obs.owner||seat.id!==id||seat.version!==evidence.version)return
    const roots=nodes.filter(node=>node.dataset.uiDriveOverlay===stack.at(-1)&&reachable(node))
    if(roots.length!==1)return
    const root=roots[0]!
    if(evidence.method==='status'?!root.matches('[role="tooltip"]'):!root.matches('[role="menu"]'))return
    seat.seen=true
    return root
  }
  function items(root:HTMLElement):Control[] {
    const nodes=[...root.querySelectorAll<HTMLElement>(itemMarker)].filter(node=>node.closest(popupMarker)===root&&drawn(node)&&reachable(node,disabled(node)))
    const rows=nodes.flatMap(node=>{
      const evidence=nativeMenuEvidence(node)
      return evidence?.kind==='item'&&node.getAttribute('data-native-menu-item')===evidence.key?[{node,evidence}]:[]
    })
    return rows.flatMap(({node,evidence})=>{
      const label=safeLabel(evidence.label)
      if(!label||rows.filter(row=>row.evidence.key===evidence.key).length!==1)return []
      const interactive=node.matches('button,[role="menuitem"],[role="menuitemcheckbox"],[role="menuitemradio"]')
      const choose=interactive&&(evidence.policy==='choose'||evidence.policy==='submenu')&&!disabled(node)&&(evidence.draft===undefined||cleanComposer())
      return [{key:`context-item:${evidence.key}:${evidence.version??''}`,role:root.matches('[role="tooltip"]')?(interactive?'button':'status'):'menuitem',label,owner:node,disabled:disabled(node),gestures:choose?['context-choose']:[]} satisfies Control]
    }).slice(0,64)
  }
  function project(obs:UiDriveObservation):UiDriveObservation {
    if(!obs.visible||!obs.owner){reset();return obs}
    if(obs.overlay||obs.overlayStack?.length){
      const root=popup(obs,true)
      if(!root)return obs
      const {menus:_,trail:__,...view}=obs
      return {...view,surface:'context-menu',menu:'context',controls:items(root)}
    }
    if(seat&&(seat.seen||seat.route!==obs.routeKey||seat.owner!==obs.owner||!seat.trigger.isConnected))reset()
    const controls=[...obs.controls]
    const offered=eligibleTriggers(obs,true)
    const counts=new Map<string,number>()
    for(const row of offered)counts.set(row.evidence.id,(counts.get(row.evidence.id)??0)+1)
    for(const {node,evidence} of offered) {
      // A row lens represents only its named, visible row, never the page underneath it.
      if(obs.surface==='menu'&&(obs.menu!=='screens'||!node.closest('[data-screen-menu] nav[aria-label="Screens"]')))continue
      if(counts.get(evidence.id)!==1)continue
      const label=safeLabel(evidence.label)
      if(!label)continue
      // Separate refs preserve the original tab/row's primary activation and the status card's independent identity.
      controls.push({key:`context-trigger:${evidence.id}:${evidence.version??''}`,role:'button',label,owner:node,disabled:disabled(node),gestures:disabled(node)?[]:evidence.method==='status'?['context-open','hover']:['context-open']})
      if(controls.length>=64)break
    }
    return {...obs,controls}
  }
  function dispatch(action:UiDriveShellAction,before:UiDriveObservation,control?:Control):ShellLanding|undefined {
    if(action.op==='context-open'||action.op==='hover') {
      if(!before.owner||before.overlay||before.overlayStack?.length||!control?.gestures?.includes(action.op))return
      const node=control.owner as HTMLElement,evidence=triggerOf(node)
      if(!evidence||action.op==='hover'&&evidence.method!=='status'||uniqueTrigger(before,evidence.id,true)!==node||disabled(node)||control.key!==`context-trigger:${evidence.id}:${evidence.version??''}`)return
      const opening=seat={trigger:node,owner:before.owner,route:before.routeKey,id:evidence.id,version:evidence.version,seen:false}
      if(evidence.method==='status')evidence.open()
      else node.click()
      return obs=>seat===opening&&obs.surface==='context-menu'&&!!popup(obs)
    }
    if(action.op!=='context-choose'&&action.op!=='context-close')return
    const root=popup(before)
    if(!root||before.surface!=='context-menu'||!seat)return
    const current=seat,trigger=triggerOf(current.trigger)
    if(!trigger)return
    const sameRoute=(obs:UiDriveObservation)=>obs.owner===before.owner&&obs.routeKey===before.routeKey
    const closed=(obs:UiDriveObservation)=>!obs.overlay&&!obs.surface&&sameRoute(obs)
    if(action.op==='context-close') {
      if(trigger.method==='status')trigger.close()
      else {
        const Keyboard=page.defaultView?.KeyboardEvent
        if(!Keyboard)return
        root.dispatchEvent(new Keyboard('keydown',{key:'Escape',bubbles:true,cancelable:true}))
      }
      return obs=>before.overlayStack!.length>1?seat===current&&obs.surface==='context-menu'&&obs.overlayStack?.length===before.overlayStack!.length-1&&!!popup(obs):closed(obs)
    }
    const row=items(root).find(c=>c.owner===control?.owner&&c.key===control.key&&!c.disabled&&c.gestures?.includes('context-choose'))
    const evidence=row&&nativeMenuEvidence(row.owner as HTMLElement)
    if(!row||evidence?.kind!=='item')return
    if(evidence.policy==='submenu'){
      const Keyboard=page.defaultView?.KeyboardEvent
      if(!Keyboard)return
      const node=row.owner as HTMLElement
      node.focus({preventScroll:true})
      node.dispatchEvent(new Keyboard('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))
      return obs=>seat===current&&obs.surface==='context-menu'&&obs.overlayStack?.length===before.overlayStack!.length+1&&!!popup(obs)
    }
    if(evidence.policy!=='choose')return
    // A status Ask calls the exact existing draft-only UI handler. Verify its local result, not message delivery.
    const chat=evidence.draft!==undefined?useChat.getState():undefined
    if(chat&&!cleanComposer())return
    const expected=evidence.draft
    ;(row.owner as HTMLElement).click()
    if(trigger.method==='status')trigger.close()
    return obs=>closed(obs)&&(!chat||useChat.getState().draft.text===expected&&useChat.getState().outbox===chat.outbox&&obs.focus==='chat')
  }
  return {project,dispatch,reset}
}
