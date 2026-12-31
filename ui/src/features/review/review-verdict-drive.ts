import { isVerdictFocusAction, type VerdictFocusAction, type VerdictFocusReceipt } from 'hobkin/src/cli/review-verdict-focus-contract.mjs'
import { mountedReviewWorkspace } from './state/live-session.ts'

export function verdictFocusSelectors(verdict: VerdictFocusAction['verdict']) {
  switch(verdict) {
    case 'discuss': return ['[data-rv-submit] [data-discuss]']
    case 'remove-review': return ['[data-remove-choice="review"]','[data-submit-line][data-remove-kind="review"]','[data-submit-line][data-remove-kind="both"]']
    case 'discard-branch': return ['[data-remove-choice="delete"]','[data-submit-line][data-remove-kind="both"]']
    default: return [`[data-submit-line][data-verdict="${verdict}"]`]
  }
}

/** Focus the offered human control only. Opening the dialogue asks for no verdict, and no click or key is generated. */
export async function dispatchVerdictFocus(action: VerdictFocusAction, mayAct: () => boolean): Promise<VerdictFocusReceipt | undefined> {
  if(!isVerdictFocusAction(action)||!mayAct())return
  const entry=mountedReviewWorkspace(), root=entry?.workspaceRoot?.()
  const current=()=>mayAct()&&entry!==null&&entry===mountedReviewWorkspace()&&root?.isConnected===true
  if(!root||!current())return
  const visible=(element:HTMLElement)=>element.isConnected&&element.getClientRects().length>0&&!element.matches(':disabled,[aria-disabled="true"]')
  const find=(selector:string)=>{const found=[...root.querySelectorAll<HTMLElement>(selector)].filter(visible);return found.length===1?found[0]:undefined}
  const controlOf=(selector:string,text?:string|null)=>
    action.verdict==='remove-review'
      ?(selector.includes('data-remove-choice')?(text?.includes('Remove the review')?'Remove the review':'Only remove the review'):selector.includes('data-remove-kind="review"')?'Remove the review':'Remove')
      :action.verdict==='discard-branch'
        ?(selector.includes('data-remove-choice')?'Remove it and delete the branch':'Remove')
        :action.verdict==='approve-merge'
          ?(text?.includes('Approve and merge')?'Approve and merge':'Merge')
          :({'approve':'Approve','request-changes':'Request changes',comment:'Publish comments',discuss:'Discuss'} as const)[action.verdict]
  const focus=():VerdictFocusReceipt|undefined=>{
    if(!current())return
    for(const selector of verdictFocusSelectors(action.verdict)) {
      const offered=find(selector)
      if(!offered||!current())continue
      offered.focus({preventScroll:true})
      if(current()&&root.ownerDocument.activeElement===offered){
        const control=controlOf(selector,offered.textContent)
        if(offered.textContent?.includes(control))return {action,state:{status:'human-handoff',control}}
      }
    }
  }
  const ready=focus()
  if(ready||action.verdict==='discuss'||root.querySelector('[aria-label="Review actions"][role="dialog"]'))return ready
  const open=find('[data-rv-submit]')
  if(!open||!current()||!find('[data-rv-submit] [data-submit]'))return
  return new Promise(resolve=>{
    const stop=()=>{observer.disconnect();clearTimeout(timer)}
    const finish=()=>{stop();resolve(focus())}
    const observer=new MutationObserver(()=>{if(!current()||root.querySelector('[aria-label="Review actions"][role="dialog"]'))finish()})
    const timer=setTimeout(finish,500)
    observer.observe(root,{childList:true,subtree:true})
    // No detail: this only opens the native dialog and never arms or confirms a choice.
    open.dispatchEvent(new CustomEvent('rv-submit'))
  })
}
