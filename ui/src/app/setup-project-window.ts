import type { SetupProjectAction } from 'hobkin/src/cli/work/setup-project-window-contract.mjs'
import { projectFolderStageFor, projectQuestionCancelFor } from '@/features/onboarding/project-pick-offer.ts'
import type { UiDriveObservation } from './ui-drive.ts'

const sole = (observation:UiDriveObservation) => observation.visible && !observation.surface && observation.overlay === 'setup' && observation.overlayStack?.length === 1 && observation.overlayStack[0] === 'setup'
const unique = (scope:ParentNode,selector:string,attribute?:string,value?:string) => {
  const nodes=[...scope.querySelectorAll<HTMLElement>(selector)].filter(node=>attribute===undefined||node.getAttribute(attribute)===value)
  return nodes.length===1?nodes[0]:undefined
}

/** Bind only to the current rendered Work question. Local state is changed by
 * the same form/setter, suggestion, child button and Back handler a human uses.
 * There is deliberately no submit/Continue/Skip and no OS chooser operation. */
export function openSetupProjectQuestion(action:SetupProjectAction,before:UiDriveObservation,page:Document,present:(node:HTMLElement)=>boolean,mayAct:()=>boolean) {
  if(!sole(before)||!mayAct())return
  const root=unique(page,'[data-ui-drive-overlay="setup"]')
  if(!root||root.getAttribute('data-setup-project-question')!==action.question)return
  const form=unique(root,'[data-setup-project-form]','data-setup-project-form',action.question)
  const input=form&&unique(form,'input[data-setup-project-input]') as HTMLInputElement|undefined
  const ready=(node:HTMLElement|undefined):node is HTMLElement=>!!node&&node.isConnected&&present(node)&&!node.matches(':disabled, [aria-disabled="true"]')
  const mounted=()=>mayAct()&&root.isConnected&&unique(page,'[data-ui-drive-overlay="setup"]')===root
  const sameQuestion=()=>mounted()&&root.getAttribute('data-setup-project-question')===action.question&&unique(root,'[data-setup-project-form]','data-setup-project-form',action.question)===form&&!!form&&unique(form,'input[data-setup-project-input]')===input&&ready(input)
  if(!form||!input||!sameQuestion())return
  let attest:()=>boolean
  if(action.op==='cancel') {
    const cancel=projectQuestionCancelFor(root)
    if(!cancel||!sameQuestion())return
    cancel()
    attest=()=>mounted()&&root.getAttribute('data-setup-project-question')!==action.question
  } else if(action.op==='focus') {
    input.focus({preventScroll:true})
    attest=()=>sameQuestion()&&page.activeElement===input
  } else if(action.op==='stage') {
    const stage=projectFolderStageFor(input)
    if(!stage||!sameQuestion())return
    input.focus({preventScroll:true})
    if(!sameQuestion()||projectFolderStageFor(input)!==stage)return
    stage(action.path)
    attest=()=>sameQuestion()&&input.value===action.path&&page.activeElement===input
  } else if(action.op==='suggest') {
    const button=unique(form,'button[data-setup-project-suggestion]','data-setup-project-suggestion',action.path)
    if(!ready(button)||!sameQuestion()||(input.value!==''&&input.value!==action.path))return
    if(input.value!==action.path)button.click()
    input.focus({preventScroll:true})
    attest=()=>sameQuestion()&&unique(form,'button[data-setup-project-suggestion]','data-setup-project-suggestion',action.path)===button&&ready(button)&&input.value===action.path&&button.getAttribute('aria-pressed')==='true'
  } else if(action.op==='pick') {
    const button=unique(form,'button[data-setup-project-path]','data-setup-project-path',action.path)
    if(!ready(button)||!sameQuestion()||!['true','false'].includes(button.getAttribute('aria-pressed')??''))return
    if(button.getAttribute('aria-pressed')!==String(action.on))button.click()
    attest=()=>sameQuestion()&&ready(button)&&unique(form,'button[data-setup-project-path]','data-setup-project-path',action.path)===button&&button.getAttribute('aria-pressed')===String(action.on)
  } else return
  return (next:UiDriveObservation)=>sole(next)&&attest()
}
