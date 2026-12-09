import {isYoloChoiceAction} from 'hobkin/src/cli/work/yolo-choice-contract.mjs'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { ruleOf, forOneProject, rulesIn, overridesIn } from '@/features/work/yolo-rules.ts'
import type { OpenYoloAction, YoloReceipt } from 'hobkin/src/cli/work/yolo-window-contract.mjs'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'

interface Landing {
  (observation: UiDriveObservation): YoloReceipt | undefined
  /** Only the dialog that this request opened can exempt its overlay from interruption. */
  ownsDialog(): boolean
}
type Drawn = (node: Element | null | undefined) => node is HTMLElement
const live = () => {
  const host=hostStore.getState()
  return isLive(host)&&host.snapshotReady&&host.snapshot.connection==='connected'&&host.work?.yolo ? host : null
}
const one = (scope: ParentNode, selector: string, attr?: string, value?: string) => {
  const nodes=[...scope.querySelectorAll<HTMLElement>(selector)].filter(node=>!attr||node.getAttribute(attr)===value)
  return nodes.length===1 ? nodes[0] : undefined
}

/** Focus only a mounted exact project, expanded readiness, or saved rule row. No Work or external action is clicked. */
export function openMountedYolo(action: OpenYoloAction, before:UiDriveObservation, page:Document, drawn:Drawn, reachable:(node:HTMLElement)=>boolean, mayAct:()=>boolean): Landing | undefined {
  if(isYoloChoiceAction(action))return // choices are bound to their socket by mountedYoloChoices
  const origin=live(), rule='rule' in action?ruleOf(action.rule):undefined
  if(!origin||!mayAct()||!before.visible||!before.owner||before.overlay||before.overlayStack?.length||before.surface)return
  const yolo=origin.work!.yolo!
  const exactProject=action.project===null?undefined:yolo.projects.filter(p=>p.slug===action.project)
  if(action.project!==null&&exactProject?.length!==1)return
  if('rule' in action&&(!rule||action.project&&!forOneProject(rule)||!yolo.rules||rulesIn(yolo,action.project)?.[action.rule]===undefined||action.project&&exactProject?.[0]?.overrides===undefined))return
  if('readiness' in action&&(exactProject?.[0]?.parts===undefined||exactProject?.[0]?.checkedAt===undefined))return
  const current=()=>{const host=live();return mayAct()&&host?.epoch===origin.epoch&&host.home===origin.home&&useView.getState().screen==='yolo'?host:null}
  if(useView.getState().screen!=='yolo')useView.getState().openScreen('yolo')
  if(!current())return
  useView.getState().engageCanvas()
  let opened=false, dialogOwner:HTMLElement|undefined, rootOwner:HTMLElement|undefined
  const present=(node:HTMLElement)=>{
    if(!current()||!node.isConnected||node.closest('[hidden],[inert],[aria-hidden="true"],[data-ending-style],[data-base-ui-inert]'))return false
    if(!drawn(node)||!reachable(node))node.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'})
    return Boolean(current()&&drawn(node)&&reachable(node))
  }
  const focus=(node:HTMLElement)=>{if(!present(node))return false;if(page.activeElement===node)return true;node.focus({preventScroll:true});return false}
  const landing = ((observed: UiDriveObservation):YoloReceipt|undefined=>{
    const host=current(), latest=host?.work?.yolo
    if(!latest||!observed.visible||observed.screen!=='yolo'||observed.routeKey!=='yolo'||observed.surface)return
    if(action.project&&latest.projects.filter(p=>p.slug===action.project).length!==1)return
    const project=latest.projects.find(p=>p.slug===action.project)
    if('rule' in action){
      if(!opened){
        if(observed.overlay||!observed.owner)return
        const root=one(page,'[data-yolo-page]');if(!root||!drawn(root))return
        const button=one(root,'button[data-yolo-settings]');if(!button||button.matches(':disabled,[aria-disabled="true"]')||!present(button))return
        rootOwner=root;opened=true;button.click();return
      }
      if(!landing.ownsDialog()||!rootOwner?.isConnected||observed.overlay!=='dialog'||observed.overlayStack?.length!==1)return
      const dialog=dialogOwner!; if(!drawn(dialog))return
      const select=one(dialog,'select[data-scope]') as HTMLSelectElement|undefined
      if(!select||!present(select))return
      const scope=action.project??''
      if(select.value!==scope){if(![...select.options].some(option=>option.value===scope)||!current())return;select.value=scope;select.dispatchEvent(new Event('change',{bubbles:true}));return}
      const row=one(dialog,'[data-rule]','data-rule',action.rule)
      if(!row||row.dataset.yoloRuleScope!==scope||!focus(row))return
      const value=rulesIn(latest,action.project)?.[action.rule]
      const source=action.project?overridesIn(latest,action.project).includes(action.rule)?'override':'inherited':'global'
      if(value===undefined||action.project&&project?.overrides===undefined||action.project&&source==='override'&&project?.rules?.[action.rule]===undefined||row.dataset.yoloRuleSource!==source||row.dataset.yoloRuleValue!==JSON.stringify(value))return
      return {project:action.project,rule:action.rule,source,value}
    }
    if(!project||!observed.owner||observed.overlay||observed.overlayStack?.length)return
    const root=one(page,'[data-yolo-page]');if(!root||!drawn(root)||rootOwner&&rootOwner!==root)return
    rootOwner=root
    const card=one(root,'[data-yolo-card]','data-yolo-card',action.project);if(!card)return
    if(!('readiness' in action))return focus(card)?{project:project.slug}:undefined
    if(project.parts===undefined||project.checkedAt===undefined)return
    const section=one(card,'[data-yolo-readiness]','data-yolo-readiness',action.project)
    const button=section&&one(section,'button[data-yolo-readiness-toggle]');if(!section||!button||!present(button))return
    if(button.getAttribute('aria-expanded')!=='true'){if(!button.matches(':disabled,[aria-disabled="true"]'))button.click();return}
    const parts=project.parts.map(({name,state})=>({name,state})),evidence={checkedAt:project.checkedAt,ready:project.ready,parts}
    if(section.dataset.yoloEvidence!==JSON.stringify(evidence)||!focus(button))return
    return {project:project.slug,readiness:true,...evidence}
  }) as Landing
  landing.ownsDialog=()=>{
    if(!opened||!current())return false
    const dialog=one(page,'[data-yolo-rules-dialog]');if(!dialog||dialogOwner&&dialogOwner!==dialog||dialog.hasAttribute('data-ending-style'))return false
    if([...page.querySelectorAll('[role="dialog"],[role="alertdialog"],dialog[open],[role="menu"],[role="listbox"]')].some(node=>node!==dialog&&!node.matches('[data-agents-dock]')&&(drawn(node)||node.matches('dialog[open]')||node.getClientRects().length>0&&node.hasAttribute('data-starting-style'))))return false
    dialogOwner=dialog;return true
  }
  return landing
}
