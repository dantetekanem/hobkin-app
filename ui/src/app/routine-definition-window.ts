import { hostStore } from '@/lib/host/client.ts'
import { isLive } from '@/lib/host/state.ts'
import { useChat } from '@/features/chat/chat-store.ts'
import { useRoutines } from '@/features/routines/store.ts'
import { draftWith, firstRoutineSuggestion, newRoutineSuggestion, repairSuggestion, templateSuggestion, useRoutineSuggestion } from '@/features/routines/ask.ts'
import { errorFile, errorText } from '@/features/routines/words.ts'
import type { DefinitionError } from '@/features/routines/types.ts'
import type { RoutineDefinitionAction, RoutineDefinitionReceipt } from 'hobkin/src/cli/routine-definition-contract.mjs'
import { useView } from './view-store.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { routineOutcomeSlot } from './routine-outcome.ts'

/** Match the reader's path digest. Only native routine-file diagnostics, never raw paths or duplicate IDs. */
export async function brokenRoutineId(home: string, error: DefinitionError): Promise<string | null> {
  if (/^duplicate routine id: /.test(error.message)) return null
  const prefix = home.replace(/\/+$/, '') + '/'
  if (!error.path.startsWith(prefix)) return null
  const relative = /^(?:routines|schedules)\/((?:daily|weekly|monthly|once|annual)\/[^/]+\.md|compatibility\/[^/]+\.json)$/.exec(error.path.slice(prefix.length))?.[1]
  if (!relative) return null
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(relative))
  return 'broken:' + [...new Uint8Array(digest)].map(byte => byte.toString(16).padStart(2,'0')).join('')
}

const source = () => {
  const host = hostStore.getState()
  return isLive(host) && host.home && host.snapshotReady && host.snapshot.connection === 'connected' && useRoutines.getState().sample === null ? host : null
}
const nativeErrors = (host: NonNullable<ReturnType<typeof source>>): DefinitionError[] => (Array.isArray(host.snapshot.errors) ? host.snapshot.errors : []).filter((row): row is DefinitionError => row && typeof row.path === 'string' && typeof row.message === 'string')
const fingerprint = (host: NonNullable<ReturnType<typeof source>>, id: string | null) => {
  const rows = (Array.isArray(host.snapshot.schedules) ? host.snapshot.schedules : []).filter(row => row?.id === id)
  return rows.length === 1 && typeof rows[0]?.expectedDefinition === 'string' && /^[a-f0-9]{64}$/.test(rows[0].expectedDefinition) ? rows[0].expectedDefinition : null
}
const exposed = (node: HTMLElement) => !node.closest('[inert], [hidden], [aria-hidden="true"], [data-ending-style], [data-base-ui-inert]') && !node.matches(':disabled, [aria-disabled="true"], [readonly]')

/** Use the same native draft buttons and version-pinned deletion store as the Routines screen. */
export function mountedRoutineDefinitionWindow(drawn: (node: Element | null | undefined) => node is HTMLElement) {
  return (action: RoutineDefinitionAction, before: UiDriveObservation, mayAct: () => boolean) => {
    const origin = source()
    if (!origin || !mayAct() || !before.visible || !before.owner || before.overlay || before.overlayStack?.length || before.surface) return
    const initial = useRoutines.getState(), id = 'id' in action ? action.id : null
    const deletion = action.op === 'delete' || action.op === 'confirm' || action.op === 'cancel'
    const expectedDefinition = deletion ? fingerprint(origin, id) : null
    const matches = initial.data.routines.filter(row => row.id === id)
    const template = initial.data.templates.filter(row => row.id === id)
    if (deletion && (matches.length !== 1 || !expectedDefinition) || action.op === 'template' && template.length !== 1) return
    if (initial.deletion?.pending || initial.deletion && (action.op !== 'confirm' && action.op !== 'cancel')) return
    if ((action.op === 'confirm' || action.op === 'cancel') && (initial.deletion?.id !== id || initial.openId !== id || before.routeKey !== 'routines' || before.selection !== `routines:${id}`)) return
    const sameHost = () => {
      const host = source()
      return host && host.home === origin.home && host.epoch === origin.epoch && host.owner === origin.owner && mayAct() ? host : null
    }
    let error: DefinitionError | undefined, resolving = action.op === 'repair', invalid = false
    if (resolving) void Promise.all(nativeErrors(origin).map(async row => ({ row, id: await brokenRoutineId(origin.home!, row) }))).then(rows => {
      const found = rows.filter(row => row.id === id)
      if (found.length === 1) error = found[0]!.row
      else invalid = true
    }).catch(() => { invalid = true }).finally(() => { resolving = false })
    if (before.routeKey !== 'routines') { useView.getState().openScreen('routines'); useView.getState().engageCanvas() }
    let owner: unknown = before.routeKey === 'routines' ? before.owner : null
    let selected = false, acted = false, expectedDraft: string | null = null
    const receipt = (status: RoutineDefinitionReceipt['status']): RoutineDefinitionReceipt => ({ op: action.op, id, status })
    return (next: UiDriveObservation): RoutineDefinitionReceipt | 'pending' | 'unavailable' => {
      if (!sameHost() || invalid || !next.visible || next.overlay || next.overlayStack?.length || next.surface) return 'unavailable'
      if (next.routeKey !== 'routines' || !next.owner) return 'pending'
      if (owner && next.owner !== owner) return 'unavailable'
      owner = next.owner
      const pane = next.owner as Element, state = useRoutines.getState()
      if (deletion) {
        const host = sameHost()
        if (!host || fingerprint(host, id) !== expectedDefinition) return 'unavailable'
        if (state.data.routines.filter(row => row.id === id).length !== 1) return 'unavailable'
        if (action.op === 'delete' && !selected) {
          selected = true
          if (state.openId !== id) { state.open(id!, `routine-${id}`); return 'pending' }
        }
        if (state.openId !== id || next.selection !== `routines:${id}`) return 'pending'
        if (action.op === 'delete' && acted) return state.deletion?.id === id && state.deletion.expectedDefinition === expectedDefinition && !state.deletion.pending ? receipt('confirmation-required') : 'unavailable'
        if (action.op === 'cancel' && acted) return state.deletion === null ? receipt('cancelled') : 'unavailable'
        if (action.op !== 'delete' && (state.deletion !== initial.deletion || state.deletion?.expectedDefinition !== expectedDefinition)) return 'unavailable'
      } else {
        if (resolving) return 'pending'
        if (action.op === 'repair') {
          const host = sameHost()
          if (!host || !error) return 'unavailable'
          const files = nativeErrors(host).filter(row => errorFile(row) === errorFile(error!))
          const shown = state.data.errors.filter(row => row.path === error!.path)
          if (files.length !== 1 || files[0]?.path !== error.path || files[0]?.message !== error.message || shown.length !== 1 || shown[0]?.message !== error.message) return 'unavailable'
        }
        if (action.op === 'template' && !state.data.templates.some(row => row === template[0])) return 'unavailable'
        if (!selected) {
          selected = true
          if (state.openId !== null) { state.close(); return 'pending' }
        }
        if (state.openId !== null || next.selection) return 'pending'
        if (acted) {
          const current = useChat.getState().draft.text
          if (current !== expectedDraft || useRoutineSuggestion.getState().suggestion) return 'unavailable'
          return receipt('unsent')
        }
      }
      const op = action.op === 'draft' && !state.data.routines.length && !state.data.errors.length ? 'first' : action.op
      let controls = [...pane.querySelectorAll<HTMLElement>(`[data-routine-definition="${op}"]`)].filter(exposed)
      if (action.op === 'repair' || action.op === 'template') controls = controls.filter(node => node.dataset.routineDefinitionId === (action.op === 'repair' ? error!.path : id))
      if (deletion) controls = controls.filter(node => node.closest('[data-routine-delete-id]')?.getAttribute('data-routine-delete-id') === id)
      if (controls.length !== 1) return 'pending'
      const control = controls[0]!
      const rendered = (): boolean => drawn(control)
      if (!rendered()) { control.scrollIntoView({block:'center', behavior:'instant'}); if (!rendered()) return 'pending' }
      if (!sameHost()) return 'unavailable'
      if (!deletion) {
        const inputs = [...control.ownerDocument.querySelectorAll<HTMLElement>('[data-chat-draft-target="main:main"][data-chat-draft-writable="true"]')].filter(node => exposed(node) && drawn(node))
        if (inputs.length !== 1 || useRoutineSuggestion.getState().suggestion) return 'unavailable'
        const words = action.op === 'template' ? templateSuggestion(template[0]!) : action.op === 'repair' ? repairSuggestion(errorFile(error!), errorText(error!)) : op === 'first' ? firstRoutineSuggestion : newRoutineSuggestion
        if ((action.op === 'template' || action.op === 'repair') && control.dataset.routineDefinitionWords !== words) return 'unavailable'
        expectedDraft = draftWith(useChat.getState().draft.text, words)
      }
      acted = true
      if (action.op === 'confirm') {
        // Confirmation is destructive; route only to the exact native human control.
        control.focus({preventScroll:true})
        if (control.ownerDocument.activeElement!==control || !sameHost()) return 'unavailable'
        const result=receipt('human-handoff')
        const confirmation=initial.deletion
        if (confirmation && id && control.isConnected && control.ownerDocument.hasFocus()) {
          result.handoff=routineOutcomeSlot.issue({id,op:'confirm'},control,observed=>{
            const live=source(), current=useRoutines.getState()
            if (!live || live.home!==origin.home || live.epoch!==origin.epoch || live.owner!==origin.owner) return false
            const rows=Array.isArray(live.snapshot.schedules)?live.snapshot.schedules.filter(row=>row?.id===id):[]
            const pinned=current.deletion
            const sameConfirmation=!!pinned && pinned.id===id && pinned.expectedDefinition===confirmation.expectedDefinition && pinned.home===confirmation.home && pinned.epoch===confirmation.epoch && pinned.navigation===confirmation.navigation
            const sameDefinition=rows.length===1 && rows[0]?.expectedDefinition===expectedDefinition
            if (observed.status==='deleted') {
              // Only the native acknowledgement can make this transition. The handler normally closes the detail after it.
              return rows.length===0 && (current.navigation===initial.navigation || current.navigation===initial.navigation+1 && current.openId===null)
            }
            if (current.navigation!==initial.navigation) return false
            if (observed.status==='pending') return sameConfirmation && (sameDefinition && current.openId===id || !!pinned?.pending && rows.length===0 && current.openId===null)
            return sameDefinition && current.openId===id && control.isConnected && pane.contains(control) && (observed.status==='refused' ? sameConfirmation : pinned===confirmation)
          },pane)
        }
        return result
      } else control.click()
      return 'pending'
    }
  }
}
