import { isSettingsReturnScreen, isUiDriveSettingsAction, type LiveSettingsAction, type LiveSettingsReceipt, type SettingsSection } from '#shared/protocol/ui-drive-settings.ts'
export type { LiveSettingsAction, LiveSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'
import { overlayOpen } from '../../app/key-page.ts'
import { isPartScreen } from '../../integration/screens.ts'
import { useView } from '../../app/view-store.ts'
import { hostStore } from '../../lib/host/client.ts'
import { applyFileSettingsVersion, readFileSettingsLive } from './start-file-sync.ts'
import { previewMountedSound } from './sound-preview.ts'
import { focusMountedSettings, mountedSettingsTarget } from './section-navigation.ts'
import { useSettingsNav } from './settings-nav-store.ts'

let opening = false

async function openSettings(section: SettingsSection | undefined, signal: AbortSignal): Promise<LiveSettingsReceipt['status']> {
  if (opening) return 'pending'
  const host = hostStore.getState()
  const current = () => !signal.aborted && !document.hidden && document.hasFocus() && !!host.home && hostStore.getState().link === 'open' &&
    hostStore.getState().home === host.home && hostStore.getState().epoch === host.epoch
  if (!current()) return 'unavailable'
  const blocked = () => {
    const view = useView.getState()
    const protectedCanvas = document.querySelector('[data-active-canvas-screen] [data-ui-drive-hold], [data-canvas-browser-area]')
    return view.spotlight || view.veil !== null || overlayOpen(document) || Boolean(protectedCanvas?.getClientRects().length)
  }
  if (blocked()) return 'pending'
  // Do not take the keyboard from a settings text edit or an open dialog.
  if (document.activeElement?.closest('[data-settings-root]') && document.activeElement.matches('input, textarea, [contenteditable="true"]')) return 'pending'
  opening = true
  try {
    return await new Promise<LiveSettingsReceipt['status']>(resolve => {
      let done = false
      let stopView = () => {}, stopHost = () => {}
      let frame: number | undefined
      const finish = (status: LiveSettingsReceipt['status']) => {
        if (done) return
        done = true
        observer.disconnect()
        stopView(); stopHost(); clearTimeout(timer)
        if (frame !== undefined) cancelAnimationFrame(frame)
        signal.removeEventListener('abort', abort)
        for (const event of ['pointerdown', 'keydown', 'input', 'visibilitychange']) document.removeEventListener(event, cancel, true)
        resolve(status)
      }
      const cancel = () => finish('pending')
      const abort = () => finish('unavailable')
      const check = () => {
        frame = undefined
        if (!current()) { finish('unavailable'); return }
        if (blocked() || useView.getState().screen !== 'settings') { finish('pending'); return }
        if (focusMountedSettings(document, section)) finish('applied')
      }
      const schedule = () => { if (!done && frame === undefined) frame = requestAnimationFrame(check) }
      const observer = new MutationObserver(schedule)
      const timer = setTimeout(() => finish('unavailable'), 2500)
      observer.observe(document.body, { childList: true, subtree: true, attributes: true,
        attributeFilter: ['data-active-canvas-screen', 'data-ui-drive-content', 'style', 'hidden', 'inert', 'aria-hidden', 'data-base-ui-inert'] })
      for (const event of ['pointerdown', 'keydown', 'input', 'visibilitychange']) document.addEventListener(event, cancel, true)
      signal.addEventListener('abort', abort, { once: true })
      if (signal.aborted) { abort(); return }
      stopHost = hostStore.subscribe(schedule)
      // Clear any active Finder filter so the target section is visible before focusing.
      if (section) useSettingsNav.getState().clearFilterIfNeeded(section)
      // Use the overlay's opener, which retains the screen and trail under Settings.
      if (useView.getState().screen !== 'settings') useView.getState().toggleSettings()
      stopView = useView.subscribe(schedule)
      schedule()
    })
  } finally { opening = false }
}

/** Close only the mounted Settings overlay, using its recorded return, never the store fallback. */
async function closeSettings(signal: AbortSignal): Promise<LiveSettingsReceipt> {
  const before = useView.getState(), host = hostStore.getState()
  const target = before.settingsReturn
  const current = () => !signal.aborted && !document.hidden && document.hasFocus() && !!host.home && hostStore.getState().link === 'open' && hostStore.getState().home === host.home && hostStore.getState().epoch === host.epoch
  // Integration names and entity identities do not belong in the public return receipt. Verify the
  // registered screen and the pre-existing native route locally, but project only a reviewed category.
  const returnedTo = isSettingsReturnScreen(target) && target!=='integration-screen' ? target : target && isPartScreen(target) ? 'integration-screen' : undefined
  const identity = target==='agent'?before.openAgent:target==='project'?before.project:target==='review'?before.openReview:target==='proof'?before.openProof:target==='digest'?before.digestId:undefined
  const targetKey = target==='agent'||target==='project' ? identity && `${target}:${identity}` : target
  const settingsRoot=mountedSettingsTarget(document)
  if (!current() || before.screen !== 'settings' || !target || !targetKey || !returnedTo || !settingsRoot?.isConnected || !settingsRoot.getClientRects().length || settingsRoot.closest('[hidden],[inert],[aria-hidden="true"],[data-base-ui-inert]')) return {status:'unavailable'}
  const remembered=before.trail.findLast(stop=>stop.screen===target)
  if(remembered?.about && identity!==remembered.about) return {status:'pending'}
  const blocked = () => useView.getState().spotlight || useView.getState().veil !== null || overlayOpen(document) || Boolean(document.activeElement?.closest('[data-settings-root]') && document.activeElement.matches('input,textarea,[contenteditable="true"]'))
  if (opening || blocked()) return {status:'pending'}
  opening = true
  try {
    return await new Promise(resolve => {
      let done=false, frame:number|undefined
      const finish=(status:LiveSettingsReceipt['status'])=>{
        if(done)return;done=true; observer.disconnect(); clearTimeout(timer); stop(); stopHost();
        if(frame!==undefined)cancelAnimationFrame(frame)
        signal.removeEventListener('abort',abort)
        for(const event of ['pointerdown','keydown','input','visibilitychange'])document.removeEventListener(event,cancel,true)
        resolve(status==='applied'?{status,returnedTo}:{status})
      }
      const cancel=()=>finish('pending'),abort=()=>finish('unavailable')
      const check=()=>{
        frame=undefined
        if(!current())return abort()
        const after=useView.getState()
        const actualIdentity = target==='agent'?after.openAgent:target==='project'?after.project:target==='review'?after.openReview:target==='proof'?after.openProof:target==='digest'?after.digestId:undefined
        if(blocked()||after.screen!==target||actualIdentity!==identity)return cancel()
        const main=document.querySelector<HTMLElement>('[data-active-canvas-screen]')
        const key=main?.dataset.activeCanvasScreen
        if(key!==targetKey)return
        const matches=[...main!.querySelectorAll<HTMLElement>('[data-canvas-screen]')].filter(node=>node.dataset.canvasScreen===key)
        if(matches.length!==1)return
        const content=matches[0]!.querySelector<HTMLElement>(':scope > [data-ui-drive-content]')
        if(!content?.isConnected || !content.getClientRects().length || content.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert]'))return
        for(let node:HTMLElement|null=content;node;node=node.parentElement){
          const style=document.defaultView?.getComputedStyle(node)
          if(style?.display==='none'||style?.visibility==='hidden'||Number(style?.opacity)===0)return
        }
        finish('applied')
      }
      const schedule=()=>{if(!done&&frame===undefined)frame=requestAnimationFrame(check)}
      const observer=new MutationObserver(schedule), timer=setTimeout(abort,2500), stop=useView.subscribe(schedule), stopHost=hostStore.subscribe(schedule)
      observer.observe(document.body,{childList:true,subtree:true,attributes:true})
      for(const event of ['pointerdown','keydown','input','visibilitychange'])document.addEventListener(event,cancel,true)
      signal.addEventListener('abort',abort,{once:true})
      if(signal.aborted)return abort()
      useView.getState().closeSettings()
      schedule()
    })
  } finally {opening=false}
}

/** Closed binding for the host's admitted main-window request. No arbitrary path, selector or value is passed across. */
export async function applyLiveSettings(action: LiveSettingsAction, signal: AbortSignal): Promise<LiveSettingsReceipt> {
  if (signal.aborted || !isUiDriveSettingsAction(action)) return { status: 'unavailable' }
  if (action.kind === 'sound-preview') { const preview = await previewMountedSound(document, signal); return preview ? {status:'applied',preview} : {status:'pending'} }
  if (action.kind === 'close-settings') return closeSettings(signal)
  if (action.kind === 'read-setting') return readFileSettingsLive(action.key, signal)
  if (action.kind === 'refresh-settings') {
    const status = await applyFileSettingsVersion(action.key, action.version, signal)
    return status === 'applied' ? { status, version: action.version } : { status }
  }
  if (action.kind === 'open-settings') {
    const status = await openSettings(action.section, signal)
    return status === 'applied' && action.section ? { status, section: action.section } : { status }
  }
  return { status: 'unavailable' }
}
