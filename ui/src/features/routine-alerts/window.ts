import { inSoundQuietHours } from '#shared/protocol/ui-settings.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { hostStore } from '@/lib/host/client.ts'
import { isLive, type HostState } from '@/lib/host/state.ts'
import { useActionItems } from '@/features/actions/store.ts'
import { useRoutines } from '@/features/routines/store.ts'
import { useSettings } from '@/features/settings/store.ts'
import { useNoticePermission } from '@/features/notifications/permission.ts'
import { needsOf, type Need } from '@/features/notifications/rules.ts'
import { reveal } from '@/features/notifications/navigation.ts'
import { remembered } from '@/app/location.ts'
import { useView } from '@/app/view-store.ts'
import { sameSignal, type RoutineAlert } from './controller.ts'
import { offeredRoutineAlert, revealRoutineAlert, routineAlertFacts } from './live.ts'
import { getRoutineAlertPreferences } from './preferences.ts'
import { alertKey, routineAlertRow } from './projection.ts'
import { runAlertWindow, type AlertNavigation } from './window-driver.ts'
import { committedRoutineAlert } from './RoutineAlertBanner.tsx'
import { type AlertWindowAction, type AlertWindowReceipt, type AlertWindowRow, type RoutinePermission } from 'hobkin/src/cli/alerts-window-contract.mjs'

function source() {
  const host = hostStore.getState()
  return isLive(host) && host.snapshotReady && !!host.home && host.snapshot.connection === 'connected' ? host : null
}
let last: { home: string|null; epoch: number; owner: HostState['owner']; token: string } | undefined
function seatOf(host: HostState) {
  if (!last || last.home !== host.home || last.epoch !== host.epoch || last.owner !== host.owner) last = { home: host.home, epoch: host.epoch, owner: host.owner, token: crypto.randomUUID() }
  return last.token
}

function inventory(host: HostState, op: AlertWindowAction['op']) {
  const now = Date.now(), seat = seatOf(host), home = host.home!, settings = useSettings.getState()
  const { alerts } = routineAlertFacts(host)
  // Use routine ids from the admitted live list, not saved/sample data; include off routines' choices separately.
  const state = useRoutines.getState()
  const rowsFromHost = host.snapshot.schedules
  const schedules = state.sample === null && Array.isArray(rowsFromHost) ? state.data.routines.filter(row => rowsFromHost.includes(row)) : []
  const routines: RoutinePermission[] = schedules.map(row => ({ routineId: row.id, enabled: row.enabled, ...getRoutineAlertPreferences(home,row.id) }))
  const rows: AlertWindowRow[] = []
  const signals = new Map<string, RoutineAlert>(), notifications = new Map<string, Need>()
  for (const signal of alerts) {
    const preference = routines.find(p => p.routineId === signal.routineId)
    if (!preference) continue
    const row = routineAlertRow(seat,signal,preference,offeredRoutineAlert(signal),now)
    rows.push(row); signals.set(row.id,signal)
  }
  const items = useActionItems.getState()
  if (!items.sample) {
    const needs = needsOf({ question: host.question, items: items.rows.filter(row => !items.answering.includes(row.id)), hobkins: host.snapshot.hobkins, messages: host.messages, now })
    for (const need of needs) {
      const occurrence = need.kind === 'question' ? [host.question?.revision,host.question?.askedAt] : need.kind === 'item' ? [items.rows.find(row=>row.id===need.id)?.item?.at] : []
      const id = alertKey(seat,['need',need.kind,need.id,need.opens,...occurrence])
      rows.push({id,kind:need.kind,title:need.title,body:need.body,needId:need.id,destination:need.opens,reach:need.reach}); notifications.set(id,need)
    }
  }
  const receipt: AlertWindowReceipt = {
    op,home,connection:host.epoch,permission:useNoticePermission.getState().state,sound:settings.sound,
    quietHours:{...settings.soundQuietHours,suppressingChime:inSoundQuietHours(settings.soundQuietHours,now)},
    routines,rows,navigation:null,
  }
  return {seat,host,receipt,signals,notifications}
}

const usable = (node: HTMLElement) => node.isConnected && !node.closest('[inert],[hidden],[aria-hidden="true"]') && !node.matches(':disabled,[aria-disabled="true"]') && node.getClientRects().length > 0
function bannerOf(signal: RoutineAlert) {
  const matches = [...document.querySelectorAll<HTMLElement>('[data-routine-alert-banner]')].filter(node => {
    const bound = committedRoutineAlert(node)
    return bound && sameSignal(bound,signal) && usable(node)
  })
  return matches.length === 1 ? matches[0] : null
}
/** Allow one committed render after navigation, not an unbounded wait on native effects. */
function painted() { return new Promise<void>(resolve => {
  const timeout = setTimeout(resolve,150)
  requestAnimationFrame(() => requestAnimationFrame(() => { clearTimeout(timeout); resolve() }))
}) }
function destinationShown(need: Need, host: HostState) {
  const view = useView.getState(), dest=need.opens
  switch (dest.to) {
    case 'question': {
      const revision = host.question?.revision
      return !!revision && [...document.querySelectorAll<HTMLElement>('[data-ui-question-sheet]')].some(node=>node.dataset.uiQuestionSheet===revision && usable(node))
    }
    case 'item': return view.screen==='actions' && remembered.getState().action===dest.id && [...document.querySelectorAll<HTMLElement>('[data-action-drive-card]')].some(node=>node.dataset.actionDriveCard===dest.id && usable(node))
    case 'hobkin': return view.screen==='agent' && view.openAgent===hobkinAgentId(dest.id) && [...document.querySelectorAll<HTMLElement>('[data-ui-drive-shown-agent]')].some(node=>node.dataset.uiDriveShownAgent===view.openAgent && usable(node))
    case 'review': return view.screen==='review' && view.openReview===dest.id && [...document.querySelectorAll<HTMLElement>('[data-ui-drive-entity-kind="review"]')].some(node=>node.dataset.uiDriveEntityId===dest.id && usable(node))
    case 'actions': return view.screen==='actions'
    case 'chat': return [...document.querySelectorAll<HTMLElement>('[data-chat-side]')].some(usable) && !view.veil
  }
}

const navigation: AlertNavigation<ReturnType<typeof inventory>> = {
  capture: op => { const host=source(); return host ? inventory(host,op) : null },
  canNavigate: (_,row,action) => document.visibilityState==='visible' && [...document.querySelectorAll<HTMLElement>('[data-ui-drive-overlay]')].filter(usable).every(node=>action.op==='open' && 'destination' in row && row.destination.to==='question' && node.dataset.uiDriveOverlay==='question'),
  reveal(capture,row) {
    const signal=capture.signals.get(row.id), need=capture.notifications.get(row.id)
    if(signal) return revealRoutineAlert(signal)
    if(!need)return false
    reveal(need.opens)
    return true
  },
  painted,
  shown(capture,row) {
    const signal=capture.signals.get(row.id),need=capture.notifications.get(row.id)
    return signal ? !!bannerOf(signal)&&offeredRoutineAlert(signal)==='banner' : !!need&&destinationShown(need,capture.host)
  },
  focus(capture,row,response) {
    const signal=capture.signals.get(row.id),banner=signal&&bannerOf(signal)
    if(!signal||!banner)return false
    const buttons=[...banner.querySelectorAll<HTMLButtonElement>('button[data-routine-alert-response]')].filter(node=>node.dataset.routineAlertResponse===response&&usable(node))
    if(buttons.length!==1)return false
    const button=buttons[0]!
    button.focus({preventScroll:true})
    return document.activeElement===button&&document.hasFocus()&&bannerOf(signal)===banner&&offeredRoutineAlert(signal)==='banner'
  },
}

/** Only reads cached permission and current facts, or reveals/focuses an existing native offer. */
export function driveAlerts(action:AlertWindowAction, mayAct:()=>boolean=()=>true):Promise<AlertWindowReceipt> {
  return runAlertWindow(action,navigation,mayAct)
}
