import type { SetupSuggestionsAction, SetupSuggestionsReceipt, SetupSuggestionCard } from 'hobkin/src/cli/setup-suggestions-contract.mjs'
import { suggestionAnswerFor, suggestionEditFor, suggestionOfferFor } from '@/features/onboarding/suggestions-offer.ts'
import type { UiDriveObservation } from './ui-drive.ts'

const sole = (o:UiDriveObservation) => o.visible && !o.surface && o.overlay==='setup' && o.overlayStack?.length===1 && o.overlayStack[0]==='setup'
const unique=(scope:ParentNode,selector:string,attribute?:string,value?:string)=>{
  const nodes=[...scope.querySelectorAll<HTMLElement>(selector)].filter(node=>attribute===undefined||node.getAttribute(attribute)===value)
  return nodes.length===1?nodes[0]:undefined
}
const cardInfo=(node:HTMLElement):SetupSuggestionCard=>({
  key:node.dataset.suggestionCard!,title:node.dataset.suggestionTitle!,mark:node.dataset.mark==='kept'||node.dataset.mark==='dropped'?node.dataset.mark:null,
  cadence:node.dataset.suggestionCadence!,exclusions:node.dataset.suggestionExclusions!,
})

/** No Done/Next-story, run or usage vote is dispatched. Even a Done request
 * is only a human handoff at the actual currently drawn button. */
export function openSetupSuggestions(action:SetupSuggestionsAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean):((next:UiDriveObservation)=>SetupSuggestionsReceipt|undefined)|undefined {
  if (!sole(before)||!mayAct()) return
  const root=unique(page,'[data-ui-drive-overlay="setup"]')
  const ready=(node:HTMLElement|undefined):node is HTMLElement=>!!node&&node.isConnected&&present(node)&&!node.matches(':disabled, [aria-disabled="true"]')
  const mounted=()=>mayAct()&&!!root&&root.isConnected&&unique(page,'[data-ui-drive-overlay="setup"]')===root&&root.dataset.setupReady==='true'
  if(!root||!mounted())return
  if(action.step!=='routines'){
    const {step}=action
    const same=()=>mounted()&&root.dataset.setupStep===step&&(step==='tour'?root.dataset.setupAsk===undefined:root.dataset.setupAsk==='choice')
    if(!same())return
    return next=>sole(next)&&same()?{step,op:'inspect',status:'awaiting-human'}:undefined
  }
  const group=unique(root,'[data-setup-suggestions]')
  if(!ready(group))return
  const goal=group.dataset.setupSuggestions!
  const offer=suggestionOfferFor(group)
  if(!offer||offer.goal!==goal)return
  const current=()=>mounted()&&suggestionOfferFor(group)===offer&&root.dataset.setupStep===`cards-${goal}`&&root.dataset.setupAsk==='cards'&&ready(group)&&unique(root,'[data-setup-suggestions]')===group&&group.dataset.setupSuggestions===goal
  if(!current())return
  const allCards=()=>[...group.querySelectorAll<HTMLElement>('[data-suggestion-card]')]
  const inView=(node:HTMLElement)=>node.closest('[data-suggestion-in-view="true"]')!==null&&ready(node)
  const cards=()=>allCards().filter(inView)
  const target= 'card' in action ? action.card : undefined
  const node=target?unique(group,'[data-suggestion-card]','data-suggestion-card',target):undefined
  const selection=()=>current()&&!!node&&inView(node)&&unique(group,'[data-suggestion-card]','data-suggestion-card',target)===node
  const changing=()=>allCards().some(card=>card.dataset.suggestionEditing==='true')
  const button=(card:HTMLElement,name:string)=>unique(card,'button[data-card-button]','data-card-button',name)
  const groupButton=(name:string)=>unique(group,'button[data-suggestions-action]','data-suggestions-action',name)
  let verify:()=>SetupSuggestionsReceipt['status']|undefined
  if(action.op==='inspect')verify=()=> 'inspected'
  else if(action.op==='done'){
    const done=groupButton('done');if(!ready(done)||changing())return
    verify=()=>ready(done)&&groupButton('done')===done?'awaiting-human':undefined
  }else if(action.op==='more'||action.op==='next'||action.op==='previous'){
    const control=groupButton(action.op)
    if(!ready(control)||changing()||!current())return
    const previous=cards().map(card=>card.dataset.suggestionCard).join('\n')
    control.click()
    verify=()=>action.op==='more'?group.dataset.suggestionsMore==='true'?'inspected':undefined:cards().map(card=>card.dataset.suggestionCard).join('\n')!==previous?'inspected':undefined
  }else {
    if(!node||!selection())return
    if(action.op==='cancel'){
      const cancel=button(node,'change')
      if(node.dataset.suggestionEditing!=='true'||!ready(cancel))return
      cancel.click()
      verify=()=>selection()&&node.dataset.suggestionEditing==='false'?'draft':undefined
    }else {
      if(changing())return
      if(action.op==='edit'){
        const edit=suggestionEditFor(node)
        if(!edit||!selection()||(action.answer!==undefined&&!ready(button(node,'change')))||!edit({cadence:action.cadence,exclusions:action.exclusions,answer:action.answer}))return
        verify=()=>selection()&&!changing()&&(action.cadence===undefined||node.dataset.suggestionCadence===action.cadence.trim())&&(action.exclusions===undefined||node.dataset.suggestionExclusions===action.exclusions.trim())&&(action.answer===undefined||suggestionAnswerFor(node)===action.answer.trim())?'draft':undefined
      }else if(action.op==='focus'||action.op==='keep'||action.op==='drop'){
        const op=action.op
        const control=button(node,op==='drop'?'drop':'keep')
        if(!ready(control))return
        if(op==='focus'){
          control.focus({preventScroll:true})
          verify=()=>selection()&&ready(control)&&page.activeElement===control?'focused':undefined
        }else {
          const mark=op==='keep'?'kept':'dropped'
          if(node.dataset.mark!==mark)control.click()
          verify=()=>selection()?(node.dataset.mark===mark?'draft':op==='keep'&&node.dataset.suggestionRefused==='true'?'refused':undefined):undefined
        }
      }else return
    }
  }
  return next=>{
    if(!sole(next)||!current())return
    const status=verify();if(!status)return
    const offered=cards().map(cardInfo)
    if(new Set(offered.map(c=>c.key)).size!==offered.length||(target&&!offered.some(card=>card.key===target)))return
    return {step:'routines',op:action.op,status,goal,cards:offered,...(target?{card:target}:{}),...(action.op==='edit'&&action.answer!==undefined?{answerEdited:true as const}:{})}
  }
}
