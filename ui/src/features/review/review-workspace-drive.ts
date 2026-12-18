import { isReviewWorkspaceAction, type ReviewWorkspaceAction, type ReviewWorkspaceReceipt, type ReviewOutlineReceipt, type ReviewFinderReceipt } from '../../../../packages/hobkin/src/cli/review-workspace-contract.mjs'
import type { Review } from '#shared/review/types.ts'
import { useView } from '@/app/view-store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useSettings } from '@/features/settings/store.ts'
import { findNodes } from './graph/finder.ts'
import { mountedFinder } from './graph/finder-drive.ts'
import { nodeAlongWire, nodeToward, turnedArrow } from './graph/navigate.ts'
import type { CameraRig } from './story/rig.ts'
import { partsToSee } from './state/look.ts'
import { unseenNeeds } from './panel/evidence.ts'
import { mountedReviewWorkspace, type ActiveReviewRegistration } from './state/live-session.ts'
import { mountedOutline } from './outline/outline-drive.ts'
import { drawnAs, reviewNodesOf, type SessionStore } from './state/session.ts'

/** The currently drawn review layer itself is authoritative, never a lookup by a node name across reviews. */
export function dispatchReviewWorkspace(action: ReviewWorkspaceAction, mayAct: () => boolean = () => true): ReviewWorkspaceReceipt | undefined {
  const entry = mountedReviewWorkspace()
  const host = hostStore.getState()
  const allowed = () => {
    const view = useView.getState()
    const current = hostStore.getState()
    const review = entry?.session.getState().review as (Review & {memoryScope?:string}) | undefined
    return mayAct() && entry !== null && entry === mountedReviewWorkspace() && view.screen === 'review' && view.openReview === action.id && isLive(current) && current.snapshotReady && current.snapshot.connection === 'connected' && entry.workspaceReady?.() === true && current.home === host.home && current.epoch === host.epoch && entry.workspaceEpoch === current.epoch && !!current.home && review?.memoryScope === `host:${current.home}`
  }
  if (!entry || !allowed()) return
  return actOnReviewWorkspace(entry.session, action, allowed, flow => useSettings.getState().setReviewGraphFlow(flow), entry.camera, entry)
}

/** The mounted store's regular navigation and memory transitions; the same store as keyboard/click controls. */
export function actOnReviewWorkspace(session: SessionStore, action: ReviewWorkspaceAction, mayAct: () => boolean, setFlow?: (flow:'left-to-right'|'top-to-bottom')=>void, camera?: Pick<CameraRig,'viewport'|'current'|'goTo'|'takeFrom'>, entry?: ActiveReviewRegistration): ReviewWorkspaceReceipt | undefined {
  if (!isReviewWorkspaceAction(action) || !mayAct()) return
  const s = session.getState()
  const same = () => {
    const review = session.getState().review
    return mayAct() && review.id === action.id && review.change.head === action.head && review.change.item === action.layer && review.snapshot === s.review.snapshot
  }
  if (!same()) return
  const node = (id:string) => s.nodeOf.has(id)
  let affected:string[]=[]
  let outline:ReviewOutlineReceipt|undefined
  let finderDetails:ReviewFinderReceipt|undefined
  const initialViewport=camera?{...camera.viewport.get()}:null
  const target = 'target' in action ? action.target : ''
  // The graph's navigation keys do not walk its graph from the Code look.
  if ((action.family === 'graph' && action.op !== 'read' || action.family === 'focus' || action.family === 'wire' || action.family === 'outline') && s.look !== 'graph') return
  if (s.editor && !(action.family === 'view' && action.op === 'read' || action.family === 'graph' && action.op === 'read')) return
  const root=entry?.workspaceRoot?.()
  const ownedPanel=(family:'finder'|'shortcuts')=>root?.querySelector<HTMLElement>(`[data-ui-drive-overlay="${family}"]`)
  switch (action.family) {
    case 'outline': {
      const mounted=mountedOutline(session,root)
      const observed=mounted?.read()
      if (!mounted || !observed || !same()) return
      outline=observed
      if(action.op==='read') break
      if(action.op==='open') { if(observed.open) return; mounted.open() }
      else {
        if(!observed.open) return
        if(action.op==='close') mounted.close()
        else if(action.op==='filter') { if(!mounted.filter(action.value)) return }
        else {
          if(!observed.rows.includes(target)||!node(target)||!mounted.select(target)) return
          affected=[drawnAs(session.getState().view,target)]
        }
      }
      outline={status:'requested'}
      break
    }
    case 'finder': {
      if (!root || s.look!=='graph') return
      if (action.op==='open') { if (s.finder) return; s.openFinder(); break }
      if (!s.finder||!ownedPanel('finder')) return
      if (action.op==='read'||action.op==='filter'||action.op==='highlight'||action.op==='select-id') {
        const mounted=mountedFinder(session,root)
        if (!mounted||!same()) return
        if (action.op==='read') finderDetails=mounted.read()
        else {
          if(action.op==='filter') mounted.filter(action.value)
          else if(action.op==='highlight') { if(!mounted.highlight(target)) return }
          else { if(!node(target)||!mounted.select(target)) return; affected=[drawnAs(session.getState().view,target)] }
          finderDetails={status:'requested'}
        }
        break
      }
      if (action.op==='select') {
        const hits=findNodes([...s.view.nodes,...s.view.hidden],target,2,s.view.flow)
        if(hits.length!==1 || !node(hits[0]!.id)) return
        const id=hits[0]!.id
        const match=s.nodeOf.get(id)!
        if (![match.id,match.title,match.subtitle,match.kind].some(value=>value?.toLowerCase()===target.toLowerCase())) return
        s.closeFinder(); s.reach(id); affected=[drawnAs(session.getState().view,id)]
        if(s.view.groupOf[id]) s.openTests(s.view.groupOf[id]!)
      } else s.closeFinder()
      root.focus({preventScroll:true}); break
    }
    case 'shortcuts': {
      if (!root || !entry?.setShortcuts || !entry.shortcutPrior || !entry.shortcutFocusRestored) return
      if(action.op==='open') { if(ownedPanel('shortcuts')) return; entry.setShortcuts(true) }
      else { if(!ownedPanel('shortcuts')) return; if(action.op==='close'){if(!entry.shortcutPrior()?.isConnected)return;entry.setShortcuts(false)} }
      break
    }
    case 'view': switch (action.op) {
      case 'read': break
      case 'mode': s.setMode(action.value); break
      case 'look': s.setLook(action.value); break
      case 'step': {
        if (s.mode !== 'story' || !Object.hasOwn(s.view.stepOf,target)) return
        s.goTo(s.view.stepOf[target]!); break
      }
      case 'number': {
        if (s.mode !== 'story' || !s.walk.steps[action.number-1]) return
        s.walkTo(action.number-1); break
      }
      case 'next': case 'previous': case 'first': case 'last': {
        if (s.mode !== 'story' || s.walk.steps.length === 0) return
        if (action.op === 'next' || action.op === 'previous') s.step(action.op === 'next' ? 1 : -1)
        else s.walkTo(action.op === 'first' ? 0 : s.walk.steps.length - 1)
        break
      }
      case 'back': if (!s.historyBack()) return; break
      case 'forward': if (!s.historyForward()) return; break
      case 'back-to-step': if (s.mode !== 'story') return; s.back(); break
    } break
    case 'graph': switch (action.op) {
      case 'read': break
      case 'whole': if (!s.leave()) s.refit(); break
      case 'fit': s.refit(); break
      case 'outline': {
        // Legacy graph action is a request only; actual mounted outline reads use the dedicated family.
        const mounted=mountedOutline(session,root)
        if(entry && !mounted) return
        if(mounted) mounted.open(); else s.toggleOutline()
        outline={status:'requested'}
        break
      }
      case 'flow': s.setFlow(action.value); setFlow?.(action.value); break
      case 'reset-layout': s.resetLayout(); break
      case 'pan': {
        if (!camera) return
        const viewport=camera.viewport.get()
        camera.takeFrom({...viewport,x:viewport.x+action.x,y:viewport.y+action.y}); break
      }
      case 'zoom': {
        if (!camera) return
        camera.goTo({...camera.current(),zoom:action.percent/100},{cut:true}); break
      }
      case 'move-node': if (!s.view.nodes.some(n=>n.id===target)) return; s.moveNode(target,{x:action.x,y:action.y}); break
      case 'toggle-zone': if (!s.toggleZone(target)) return; break
      case 'toggle-group': if (!Object.hasOwn(s.view.plan.groups,target)||!s.toggleGroup(target)) return; break
      case 'next-zone': case 'previous-zone': if (!s.nextZone(action.op==='next-zone'?1:-1)) return; break
    } break
    case 'focus': switch (action.op) {
      case 'node': if (!node(target)) return; s.reach(target); affected=[drawnAs(session.getState().view,target)]; break
      case 'find': {
        // Same matcher as Finder. Never pick an ambiguous result on the user's behalf.
        const hits=findNodes([...s.view.nodes,...s.view.hidden],target,2,s.view.flow)
        if (hits.length!==1 || !node(hits[0]!.id)) return
        s.closeFinder(); s.reach(hits[0]!.id); affected=[drawnAs(session.getState().view,hits[0]!.id)]
        if (s.view.groupOf[hits[0]!.id]) s.openTests(s.view.groupOf[hits[0]!.id]!)
        break
      }
      case 'neighbor': {
        const from=s.pointed ?? s.focus[0] ?? null
        const direction=turnedArrow(action.value,s.view.flow)
        const along=from&&(direction==='left'||direction==='right')?nodeAlongWire(s.view.nodes,s.view.edges,from,direction,s.view.flow):null
        const next=along??nodeToward(s.view.nodes,from,action.value,s.view.flow)
        if (!next) return
        s.focusOn(next); affected=[drawnAs(session.getState().view,next)]; break
      }
      case 'next-unseen': case 'previous-unseen': if (!s.nextUnseen(action.op==='next-unseen'?1:-1)) return; break
    } break
    case 'seen': {
      if (action.op==='toggle-file') {
        const file=s.review.files.find(f=>f.id===target)
        if (s.look!=='code'||!file||!s.toggleFileSeen(target)) return
        affected=partsToSee(s.review.nodes,file).map(n=>n.id); break
      }
      if (!node(target)) return
      const ids=reviewNodesOf(s.view,target).filter(id=>s.review.nodes.some(n=>n.id===id))
      if (!ids.length) return
      affected=ids
      const all=ids.every(id=>s.seen.has(id)), some=ids.some(id=>s.seen.has(id))
      if (action.op==='toggle'||action.op==='mark'&&!all) { if (!s.toggleSeen(target)) return }
      else if (action.op==='unmark'&&some) {
        // A group with mixed marks cannot be cleared by toggling its card (that would mark all).
        for (const id of ids) if (session.getState().seen.has(id)) session.getState().toggleSeen(id)
      }
      break
    }
    case 'wire': switch (action.op) {
      case 'open': if (!s.edgeOf.has(target)) return; s.openWire(target); break
      case 'close': s.openWire(null); break
      case 'next': {
        const wires=s.view.edges.filter(e=>s.focus.includes(e.from)||s.focus.includes(e.to)).map(e=>e.id)
        s.openWire(wires[(s.wire?wires.indexOf(s.wire):-1)+1]??null); break
      }
      case 'confirm': case 'remove': case 'restore': {
        if (s.review.edges.find(e=>e.id===target)?.certainty!=='model' || !s.edgeOf.has(target) && !(action.op==='restore' && s.view.removed.some(e=>e.id===target))) return
        s.decideWire(target,action.op==='confirm'?'confirmed':action.op==='remove'?'removed':null)
        if (action.op==='remove'&&s.wire===target) s.openWire(null)
        break
      }
    } break
  }
  if (!same()) return
  const after=session.getState()
  const selectedNode=action.family==='graph'&&action.op==='move-node'?after.nodeOf.get(target):undefined
  if (action.family==='graph'&&action.op==='move-node'&&(!selectedNode||selectedNode.position.x!==action.x||selectedNode.position.y!==action.y)) return
  const read=action.family==='graph'&&action.op==='read'||action.family==='view'&&action.op==='read'
  const remainingUnseen = after.review.nodes.some(node => node.attention) ? unseenNeeds(after.review.nodes, after.seen) : null
  // A named topic still confirms its constituent stepIds below, without claiming a numbered stop.
  const stop = after.walk.detail ? null : after.walk.steps[after.walk.index]
  return {action,state:{...(outline?{outline}:{}),...(finderDetails?{finderDetails}:{}),remainingUnseen,panel:null,mode:after.mode,look:after.look,step:stop?.id??null,stepNumber:stop?after.walk.index+1:null,focus:[...after.focus],whole:after.story.whole,finder:after.finder,outlineAsked:after.outlineAsked,wire:after.wire,flow:after.view.flow,seen:[...after.seen],removed:after.view.removed.map(e=>e.id),confirmed:after.view.edges.filter(e=>e.decision==='confirmed').map(e=>e.id),viewport:camera?{...camera.viewport.get()}:null,stepIds:after.view.story[after.story.step]?.steps??[],pointed:after.pointed,moveKey:after.move.key,initialMoveKey:s.move.key,initialOutlineAsked:s.outlineAsked,focusedGraph:after.view.plan.active,foldedZones:[...(after.fold.zones??[])],openedGroups:[...after.fold.opened],affected,initialViewport,markedAll:affected.length>0&&affected.every(id=>after.seen.has(id)),position:selectedNode?{...selectedNode.position}:null,available:read?{nodes:[...after.nodeOf.keys()],steps:after.walk.steps.flatMap(step=>step.steps),wires:[...after.edgeOf.keys()],zones:after.view.zones.map(z=>z.id),groups:after.view.plan.order,files:after.review.files.map(f=>f.id)}:null}}
}
