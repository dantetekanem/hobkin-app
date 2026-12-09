import { isDirectionsEditorAction, type DirectionsEditorAction, type DirectionsEditorControl, type DirectionsEditorReceipt } from 'hobkin/src/cli/directions-editor-contract.mjs'
import { flushSync } from 'react-dom'
import { hostStore } from '../../lib/host/client.ts'
import { mountedSettingsTarget } from './section-navigation.ts'

type Owner = {
  tile: HTMLElement
  current: () => boolean
  revision: string
  controls: DirectionsEditorControl[]
  warn: () => void
  stay: () => void
}
const mounted = new WeakMap<HTMLElement, Owner>()
export function registerDirectionsEditor(node: HTMLElement, owner: Owner): () => void {
  mounted.set(node, owner)
  return () => { if (mounted.get(node) === owner) mounted.delete(node) }
}
function drawn(node: HTMLElement): boolean {
  if (!node.isConnected || !node.getClientRects().length || node.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert],[data-ending-style]')) return false
  for (let n: HTMLElement|null=node; n; n=n.parentElement) {
    const style=n.ownerDocument.defaultView?.getComputedStyle(n)
    if (style?.display==='none' || style?.visibility==='hidden' || style?.opacity==='0') return false
  }
  return true
}
/** The editor is already open; no opener, read, save or destructive click originates here. */
export function applyDirectionsEditor(action: DirectionsEditorAction, signal: AbortSignal, page: Document = document): Promise<DirectionsEditorReceipt> {
  const failure=(status:'unavailable'|'pending'|'stale'): DirectionsEditorReceipt => ({...action,status})
  const run=(): DirectionsEditorReceipt => {
    if (!isDirectionsEditorAction(action) || signal.aborted || page.hidden || !page.hasFocus()) return failure('unavailable')
    const host=hostStore.getState(), root=mountedSettingsTarget(page)
    if (!host.home || host.link!=='open' || !host.snapshotReady || page.querySelectorAll('[data-active-canvas-screen="settings"]').length!==1 || !root || !root.isConnected) return failure('unavailable')
    const tiles=[...root.querySelectorAll<HTMLElement>('[data-directions-editor-tile]')]
    const panels=[...page.querySelectorAll<HTMLElement>('[data-directions-editor-panel]')].filter(drawn)
    if (tiles.length!==1 || panels.length!==1) return failure('unavailable')
    const panel=panels[0]!, editors=[...panel.querySelectorAll<HTMLElement>('[data-directions-editor-owner]')]
    if (editors.length!==1 || !drawn(editors[0]!)) return failure('unavailable')
    if ([...page.querySelectorAll<HTMLElement>('[role="dialog"],[role="alertdialog"],dialog[open],[role="menu"],[role="listbox"]')].some(node=>node!==panel && !node.matches('[data-agents-dock]') && (drawn(node)||node.matches('dialog[open]')))) return failure('unavailable')
    const editor=editors[0]!, owner=mounted.get(editor)
    const current=()=> !signal.aborted && !page.hidden && page.hasFocus() && mounted.get(editor)===owner && owner?.current() && owner.tile===tiles[0] && mountedSettingsTarget(page)===root && owner.tile.isConnected && drawn(editor) && drawn(panel)
    if (!owner || !current()) return failure('unavailable')
    if (action.op==='status') return {...action,status:'applied',result:{revision:owner.revision,controls:[...owner.controls]}}
    if (action.revision!==owner.revision) return failure('stale')
    if (!owner.controls.includes(action.op)) return failure('pending')
    if (action.op==='stay' || action.op==='close' && owner.controls.includes('revert')) {
      const warning = action.op==='close'
      // Only the reversible warning is dispatched, through the editor's own state transition.
      // Derive success from the replacement committed registration, not the requested state.
      flushSync(() => warning ? owner.warn() : owner.stay())
      const committed=mounted.get(editor)
      if (signal.aborted || !committed || !committed.current() || committed.tile!==owner.tile || committed.revision===owner.revision || !drawn(editor) || committed.controls.includes('discard')!==warning || !committed.controls.includes(warning?'stay':'close')) return failure('unavailable')
      return {...action,status:'applied',result:{effect:warning?'warned':'stayed'}}
    }
    const selector=action.op==='close'||action.op==='discard'?'[data-slot="dialog-close"]':`[data-directions-editor-control="${action.op}"]`
    const targets=[...panel.querySelectorAll<HTMLElement>(selector)]
    if (targets.length!==1 || !drawn(targets[0]!) || targets[0]!.matches(':disabled,[aria-disabled="true"]')) return failure('pending')
    targets[0]!.focus({preventScroll:true})
    return current() && page.activeElement===targets[0] ? {...action,status:'pending',result:{handoff:true}} : failure('unavailable')
  }
  return Promise.resolve(run())
}
