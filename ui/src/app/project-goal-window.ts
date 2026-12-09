import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { SECTION_ID } from '@/features/project/model.ts'
import { openMountedProject } from './project-window.ts'
import { useView } from './view-store.ts'
import type { ShellLanding, UiDriveObservation } from './ui-drive.ts'

export type GoalWindowDestination = { screen:'project'; project:string; goal:string; planner?:true }
export type GoalWindowReceipt = { screen:'project'; project:string; goal:string; planner?:string }
export type GoalWindowLanding = ShellLanding & { receipt: GoalWindowReceipt }
type Drawn = (node: Element | null | undefined) => node is HTMLElement

/** Opening a goal is navigation only. Opening its planner uses the already-linked conversation's native control. */
export function openMountedGoal(action:GoalWindowDestination,before:UiDriveObservation,page:Document,drawn:Drawn,reachable:(node:HTMLElement)=>boolean,mayAct:()=>boolean):GoalWindowLanding|undefined {
  const select = () => {
    const host=hostStore.getState()
    if (!isLive(host) || !host.snapshotReady || host.snapshot.connection!=='connected') return
    const projects=host.work?.projects.filter(row=>row.slug===action.project && row.state==='chosen')
    const goals=projects?.length===1 ? projects[0]?.goals?.filter(row=>row.id===action.goal) : undefined
    if(goals?.length!==1) return
    const goal=goals[0]!
    const planner=goal.hobkin && host.snapshot.hobkins?.filter(row=>row.id===goal.hobkin).length===1 ? goal.hobkin : null
    return {home:host.home,epoch:host.epoch,identity:JSON.stringify([goal.id,goal.words,goal.at,goal.state,goal.hobkin]),planner}
  }
  const origin=select()
  if(!origin || action.planner && !origin.planner || !mayAct()) return
  const current=()=>{
    const next=select()
    return !!next && mayAct() && next.home===origin.home && next.epoch===origin.epoch && next.identity===origin.identity && (!action.planner || next.planner===origin.planner)
  }
  const project=openMountedProject({screen:'project',project:action.project,section:'goals'},before,page,drawn,reachable,current)
  if(!project) return
  const receipt:GoalWindowReceipt={screen:'project',project:action.project,goal:action.goal,...(action.planner && origin.planner ? {planner:origin.planner}:{})}
  let selected=false,opened=false,owner:HTMLElement|undefined
  const verify: ShellLanding=observed=>{
    if(!current() || !observed.visible || !observed.owner || observed.overlay || observed.overlayStack?.length || observed.surface) return false
    if(opened && origin.planner) {
      const agent=hobkinAgentId(origin.planner)
      return observed.screen==='agent' && observed.routeKey===`agent:${agent}` && observed.selection===`agent:${agent}` && useView.getState().openAgent===agent
    }
    if(!selected){if(!project(observed))return false;selected=true}
    if(observed.screen!=='project'||observed.routeKey!==`project:${action.project}`||!observed.owner)return false
    const sections=[...(observed.owner as HTMLElement).querySelectorAll<HTMLElement>('section[id]')].filter(node=>node.id===SECTION_ID.goals)
    if(sections.length!==1)return false
    const rows=[...sections[0]!.querySelectorAll<HTMLElement>('[data-goal]')].filter(node=>node.dataset.goal===action.goal && node.dataset.goalProject===action.project)
    const row=rows.length===1?rows[0]:undefined
    if(!row||owner&&row!==owner||row.closest('[hidden],[inert],[aria-hidden="true"],[data-ending-style]'))return false
    owner??=row
    row.scrollIntoView({block:'center',behavior:'instant'})
    if(!current()||!drawn(row))return false
    if(!action.planner){if(page.activeElement!==row){row.focus({preventScroll:true});return false}return reachable(row)}
    if(row.dataset.goalPlanner!==origin.planner)return false
    const buttons=[...row.querySelectorAll<HTMLButtonElement>('button[data-goal-conversation]')].filter(node=>node.dataset.goalConversation===origin.planner)
    const button=buttons.length===1?buttons[0]:undefined
    if(!button||!drawn(button)||!reachable(button)||button.matches(':disabled,[aria-disabled="true"]')||!current())return false
    opened=true;button.click();return false
  }
  return Object.assign(verify,{receipt})
}
