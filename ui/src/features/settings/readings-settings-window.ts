import { isReadingsAction, isReadingsReceipt, type ReadingsAction, type ReadingsReceipt } from 'hobkin/src/cli/readings-settings-contract.mjs'
import { hostStore } from '../../lib/host/client.ts'
import { overlayOpen } from '../../app/key-page.ts'
import { useView } from '../../app/view-store.ts'
import { useNerdStats } from './nerd-stats-store.ts'
import { mountedSettingsTarget } from './section-navigation.ts'
import { readCommitted, sameReadingHost, type ReadingHost } from './readings-owner.ts'

function unique(root: ParentNode, selector: string): HTMLElement | undefined {
  const controls = root.querySelectorAll<HTMLElement>(selector)
  return controls.length === 1 ? controls[0] : undefined
}
function drawn(control: HTMLElement | undefined): control is HTMLElement {
  if (!control || !control.isConnected || !control.getClientRects().length || control.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert],[data-ending-style]') || control.matches(':disabled,[aria-disabled="true"]')) return false
  for (let node:HTMLElement|null = control; node; node=node.parentElement) {
    const style = node.ownerDocument.defaultView?.getComputedStyle(node)
    if (style?.display === 'none' || style?.visibility === 'hidden' || style?.opacity === '0') return false
  }
  return true
}
function panel(page: Document): HTMLElement | undefined {
  const target = unique(page,'[data-readings-stats-panel]')
  return drawn(target) && target.contains(page.activeElement) ? target : undefined
}
function nextFrame(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    let frame = 0
    const done = () => { cancelAnimationFrame(frame); signal.removeEventListener('abort',done); clearTimeout(timer); resolve() }
    const timer = setTimeout(done,250)
    frame = requestAnimationFrame(done)
    signal.addEventListener('abort',done,{once:true})
    if (signal.aborted) done()
  })
}
/** Only the owner's committed observations, or focus an exact native control. Reads never open panels or query providers. */
export function applyReadingsSettings(action: ReadingsAction, signal: AbortSignal): Promise<ReadingsReceipt> {
  return applyMountedReadings(action,signal,{
    page:document, host:hostStore.getState, openStats:()=>useNerdStats.getState().setOpen(true), frame:nextFrame,
    viewBlocked:()=>useView.getState().spotlight || useView.getState().veil !== null,
  })
}
interface ReadingsWindow {
  page:Document; host:()=>ReadingHost; openStats:()=>void; frame:(signal:AbortSignal)=>Promise<void>; viewBlocked:()=>boolean
}
export async function applyMountedReadings(action: ReadingsAction, signal: AbortSignal, window: ReadingsWindow): Promise<ReadingsReceipt> {
  const { page, host:currentHost, openStats, frame, viewBlocked } = window
  const unavailable = {...action,status:'unavailable'} as const
  const pending = {...action,status:'pending'} as const
  if (!isReadingsAction(action) || signal.aborted) return unavailable
  const host = currentHost()
  const current = () => !signal.aborted && !page.hidden && page.hasFocus() && sameReadingHost(host,currentHost())
  if (!current()) return unavailable
  if (action.kind === 'stats-show') {
    const statsPanel = panel(page)
    const owner = statsPanel && unique(statsPanel,'[data-readings-stats]')
    const reading = owner && readCommitted(owner,page,currentHost())
    const reply = reading?.kind === 'stats' ? {...action,status:'applied' as const,result:reading.value} : unavailable
    return isReadingsReceipt(reply) ? reply : unavailable
  }
  if (action.kind === 'stats-open' && panel(page)) return {...action,status:'applied'}
  const blocked = () => overlayOpen(page) || viewBlocked() || Boolean(page.querySelector('[data-active-canvas-screen] [data-ui-drive-hold], [data-canvas-browser-area]')?.getClientRects().length)
  if (blocked()) return pending
  const busy = () => page.activeElement?.matches('input,textarea,[contenteditable="true"]')
  if (action.kind === 'stats-open') {
    if (busy()) return pending
    // The same owner as Settings and Spotlight; mounting Settings solely for this would start provider lookups.
    openStats()
    for (let i=0;i<3 && current();i++) {
      await frame(signal)
      if (panel(page) && current()) return {...action,status:'applied'}
    }
    return pending
  }
  if (action.kind === 'about-open' || action.kind === 'about-link') {
    if (busy()) return pending
    // Do not enter Settings on behalf of this operation: its provider tiles read on mount.
    const root = mountedSettingsTarget(page)
    if (!current() || !root || blocked()) return unavailable
    const about = unique(root,'[data-readings-about]')
    const control = action.kind === 'about-open' ? about : about && unique(about,`[data-about-link="${action.link}"]`)
    if (!drawn(control)) return unavailable
    control.scrollIntoView({block:'nearest',inline:'nearest'})
    control.focus({preventScroll:true})
    if (!current() || blocked() || mountedSettingsTarget(page)!==root || page.activeElement!==control || !drawn(control)) return unavailable
    return action.kind === 'about-link' ? {...action,status:'pending',result:'handoff'} : {...action,status:'applied'}
  }
  // No subscriptions command may mount Settings: its UI mounts provider lookups on entry.
  const section = mountedSettingsTarget(page,'subscriptions')
  const owner = section && unique(section,'[data-readings-subscriptions]')
  if (!owner) return unavailable
  const read = () => current() && !blocked() && mountedSettingsTarget(page,'subscriptions')===section && unique(section!,'[data-readings-subscriptions]')===owner ? readCommitted(owner,page,currentHost()) : undefined
  let reading = read()
  if (reading?.kind !== 'subscriptions') return unavailable
  if (action.kind !== 'subscriptions-show' && reading.value.expanded !== (action.kind==='subscriptions-expand')) {
    const toggle = unique(section!,'[data-readings-subscriptions-toggle]')
    if (!drawn(toggle)) return unavailable
    if (page.activeElement?.matches('input,textarea,[contenteditable="true"]')) return pending
    toggle.click()
    await frame(signal)
    reading = read()
    if (reading?.kind !== 'subscriptions' || reading.value.expanded !== (action.kind==='subscriptions-expand')) return pending
  }
  const reply = {...action,status:'applied' as const,result:reading.value}
  return isReadingsReceipt(reply) ? reply : unavailable
}
