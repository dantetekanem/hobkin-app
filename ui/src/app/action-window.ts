import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useActionItems } from '@/features/actions/store.ts'
import type { WaitingRow } from '@/features/actions/items.ts'
import { inspectActionRow } from '@/features/actions/inspection.ts'
import { committedActionCard,committedActionScreen,committedLocalTest } from '@/features/actions/drive-binding.ts'
import { useReportReply } from '@/features/reports/reply.ts'
import { remembered } from './location.ts'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import type { ActionWindowAction, ActionWindowReceipt, ActionWindowRow } from 'hobkin/src/cli/action-window-contract.mjs'

/** Reuse precisely the filtered, pending rows of the native Actions screen. */
function liveRows(): WaitingRow[] | null {
  const host = hostStore.getState(), state = useActionItems.getState()
  if (!isLive(host) || !host.snapshotReady || host.snapshot.connection !== 'connected' || state.sample) return null
  return state.rows.filter(row => !state.answering.includes(row.id))
}
export function mountedActionWindow(drawn:(node:Element|null|undefined)=>node is HTMLElement) {
  return (action:ActionWindowAction,before:UiDriveObservation,mayAct:()=>boolean) => {
    const host = hostStore.getState(), rows = liveRows()
    if (!rows || !mayAct()) return
    const listed = action.op === 'list' ? rows : rows.filter(row => row.id === action.id)
    if (action.op !== 'list' && listed.length !== 1) return
    const result = listed.map(inspectActionRow)
    if (result.some(row=>!row) || new Set(listed.map(row=>row.id)).size !== listed.length) return
    if(action.op==='review'&&!result[0]?.review || action.op==='link'&&!result[0]?.links[action.ordinal-1])return
    if (action.op === 'local-test' && (!result[0]?.localTest || action.part && (before.routeKey!=='actions'||before.selection!==`actions:${action.id}`))) return
    const receipt:ActionWindowReceipt={op:action.op,rows:result as ActionWindowRow[]}
    const current = () => {
      const now = hostStore.getState(), latest = liveRows()
      return mayAct() && now.home === host.home && now.owner === host.owner && now.epoch === host.epoch && latest && (action.op === 'list' ? latest.length === rows.length && latest.every((r,i)=>r===rows[i]) : latest.filter(row=>row.id===action.id).length===1 && latest.includes(listed[0]!))
    }
    if (before.routeKey !== 'actions') { useView.getState().openScreen('actions'); useView.getState().engageCanvas() }
    let selected=false, owner:Element|null=null, discussed=false, requestedGeneration:number|null=null, previewOwner:HTMLDetailsElement|null=null, closed=false
    return (next:UiDriveObservation):ActionWindowReceipt|'pending'|'unavailable' => {
      if (!current() || !next.visible || next.overlay || next.overlayStack?.length || next.surface) return 'unavailable'
      if (next.routeKey !== 'actions' || !next.owner) return 'pending'
      if (owner && owner !== next.owner) return 'unavailable'
      owner=next.owner as Element
      const root=owner.querySelector('[data-action-drive-root]')
      if (!root || !drawn(root)) return 'pending'
      const shown=committedActionScreen(root)
      if(!shown||shown.length!==rows.length||!shown.every((row,index)=>row===rows[index]))return 'pending'
      if (action.op === 'list') return receipt
      if (!selected) { selected=true; if(remembered.getState().action!==action.id){remembered.setState({action:action.id});return 'pending'} }
      if (next.selection !== `actions:${action.id}` || remembered.getState().action !== action.id) return 'pending'
      const cards=[...root.querySelectorAll<HTMLElement>(`[data-action-drive-card="${CSS.escape(action.id)}"]`)].filter(drawn)
      if(cards.length!==1)return 'pending'
      const card=cards[0]!,binding=committedActionCard(card)
      if(binding?.row!==listed[0])return 'pending'
      if (action.op === 'discuss' && !discussed) { binding.discuss(); discussed=true }
      if (action.op === 'discuss' && (useReportReply.getState().report?.id !== action.id || useReportReply.getState().report?.kind !== 'item')) return 'unavailable'
      if(action.op==='review'||action.op==='link') {
        const ordinal=action.op==='link'?action.ordinal:null
        const controls=[...card.querySelectorAll<HTMLElement>(ordinal===null?'[data-action-drive-review]':'[data-action-drive-link]')]
        const matching=ordinal===null?controls:controls.filter(node=>node.getAttribute('href')===result[0]!.links[ordinal-1]?.url)
        const target=matching.length===1?matching[0]:null
        if(!target||!current())return 'unavailable'
        target.scrollIntoView({block:'center',behavior:'instant'});if(!drawn(target))return 'pending'
        target.focus({preventScroll:true});if(target.ownerDocument.activeElement!==target)return 'unavailable'
        // Opening Change Review can start review work. External links also need a human confirmation.
        return {...receipt,handoff:ordinal===null?{status:'human-handoff',kind:'review'}:{status:'human-handoff',kind:'link',ordinal}}
      }
      if (action.op === 'local-test') {
        const details=card.querySelector<HTMLDetailsElement>('[data-action-local-test]')
        const bound=details&&committedLocalTest(details)
        if(!details||!bound)return 'pending'
        if(previewOwner&&previewOwner!==details)return 'unavailable'
        previewOwner=details
        const summary=details.querySelector<HTMLElement>('summary')
        if(!summary)return 'unavailable'
        if(action.part==='back') {
          if(!closed){if(!details.open)return 'unavailable';details.open=false;summary.focus({preventScroll:true});closed=true}
          if(details.open)return 'unavailable'
          return {...receipt,preview:{status:'closed'}}
        }
        if(!details.open){
          if(action.part||requestedGeneration!==null)return 'unavailable'
          if(!current())return 'unavailable'
          summary.scrollIntoView({block:'nearest',behavior:'instant'});if(!drawn(summary))return 'pending'
          requestedGeneration=bound.generation+1;details.open=true;return 'pending'
        }
        if(action.part==='refresh'&&requestedGeneration===null){requestedGeneration=bound.generation+1;bound.refresh();return 'pending'}
        if(bound.generation===0||bound.loading||requestedGeneration!==null&&bound.generation<requestedGeneration)return 'pending'
        if(!bound.info)return action.part==='guide-1'||action.part==='guide-2'?'unavailable':{...receipt,preview:{status:'unavailable'}}
        const {repo,head,candidate,dirty,guides}=bound.info
        const offered=bound.labels.map((label,index)=>({label,path:guides[index]??null}))
        let focusedGuide:1|2|null=null
        if(action.part==='guide-1'||action.part==='guide-2') {
          focusedGuide=action.part==='guide-1'?1:2
          const path=offered[focusedGuide-1]?.path
          if(!path)return 'unavailable'
          const guide=details.querySelector<HTMLElement>(`a[data-action-local-guide="${focusedGuide}"]`)
          if(!guide||guide.getAttribute('data-file')!==path||!current())return 'unavailable'
          guide.scrollIntoView({block:'center',behavior:'instant'});if(!drawn(guide))return 'pending'
          guide.focus({preventScroll:true});if(guide.ownerDocument.activeElement!==guide)return 'unavailable'
        }
        return {...receipt,preview:{status:'ready',repo,head,candidate,dirty,guides:offered,focusedGuide}}
      }
      return receipt
    }
  }
}
