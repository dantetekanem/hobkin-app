import { isProjectHandoffTarget, type ProjectHandoffOffer, type ProjectWindowDestination, type ProjectWindowReceipt } from 'hobkin/src/cli/work/project-window-contract.mjs'

type Project = Extract<ProjectWindowDestination,{screen:'project'}>
type Entry = { offer: ProjectHandoffOffer; node: HTMLElement; fingerprint:string }
type Seat = { home: string|null; epoch:number; owner:object; work:object; root:HTMLElement; section:HTMLElement; project:string; entries:Entry[] }
const seats = new WeakMap<Document, Seat>()
const enabled = (node:HTMLElement) => node.isConnected && !node.closest('[hidden],[inert],[aria-hidden="true"],[data-base-ui-inert],[data-ending-style]') && !node.matches(':disabled,[aria-disabled="true"]')
function rows(section:HTMLElement, action:Project) {
  const kind=action.section
  const selector = kind==='readiness' ? 'a[data-project-handoff-row][data-project-handoff-target]' : 'button[data-project-handoff-row][data-project-handoff-target]'
  return [...section.querySelectorAll<HTMLElement>(selector)].filter(node =>
    enabled(node) && isProjectHandoffTarget(kind,action.project,node.dataset.projectHandoffRow,node.dataset.projectHandoffTarget) &&
    (kind!=='readiness' || node.getAttribute('href')===node.dataset.projectHandoffTarget))
}
const fingerprint = (node:HTMLElement) => JSON.stringify([node.dataset.projectHandoffRow,node.dataset.projectHandoffTarget,node.dataset.projectHandoffVersion,node.getAttribute('aria-label')])
/** Bind only actual native review and PR controls. Following never invokes either handler. */
export function projectHandoff(page:Document, action:Project, source:{home:string|null;epoch:number;owner:object;work:object}, root:HTMLElement, section:HTMLElement, current:()=>boolean, present:(node:HTMLElement)=>boolean):ProjectWindowReceipt|undefined {
  if (!current()) return
  if (action.inspect) {
    const offered=rows(section,action)
    if (offered.length>128 || new Set(offered.map(node=>node.dataset.projectHandoffRow)).size!==offered.length) return
    const entries=offered.map(node=>({node,fingerprint:fingerprint(node),offer:{ref:crypto.randomUUID(),row:node.dataset.projectHandoffRow!,target:node.dataset.projectHandoffTarget!}}))
    if (!current()) return
    seats.set(page,{...source,root,section,project:action.project,entries})
    return {...action,offers:entries.map(entry=>entry.offer)}
  }
  const seat=seats.get(page)
  const entry=seat?.entries.find(({offer})=>offer.ref===action.follow && offer.row===action.row && offer.target===action.target)
  if (!entry || !seat || seat.home!==source.home || seat.epoch!==source.epoch || seat.owner!==source.owner || seat.work!==source.work || seat.root!==root || seat.section!==section || seat.project!==action.project) return
  const exact=()=>{
    const found=rows(section,action).filter(node=>node.dataset.projectHandoffRow===entry.offer.row)
    return current() && found.length===1 && found[0]===entry.node && fingerprint(entry.node)===entry.fingerprint
  }
  if (!exact() || !present(entry.node) || !exact()) return
  if (page.activeElement!==entry.node) entry.node.focus({preventScroll:true})
  if (!exact() || !present(entry.node) || page.activeElement!==entry.node) return
  seats.delete(page)
  return {...action,handoff:entry.offer}
}
