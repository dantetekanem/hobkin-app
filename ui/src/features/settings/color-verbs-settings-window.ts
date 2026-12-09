import { isColorVerbsAction, type ColorVerbsAction, type ColorVerbsReceipt } from 'hobkin/src/cli/color-verbs-settings-contract.mjs'
import { hostStore } from '../../lib/host/client.ts'
import { applyLiveSettings } from './live-window.ts'
import { mountedSettingsTarget } from './section-navigation.ts'

type Status = ColorVerbsReceipt['status']
type Section = 'appearance'|'working-verbs'

function unique(root: ParentNode, selector: string): HTMLElement | undefined {
  const matches = root.querySelectorAll<HTMLElement>(selector)
  return matches.length === 1 ? matches[0] : undefined
}
function drawn(node: HTMLElement | undefined): node is HTMLElement {
  if (!node || !node.isConnected || !node.getClientRects().length || node.matches(':disabled,[aria-disabled="true"]') || node.closest('[inert],[hidden],[aria-hidden="true"],[data-base-ui-inert],[data-ending-style]')) return false
  for (let current: HTMLElement|null = node; current; current = current.parentElement) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    if (style?.display === 'none' || style?.visibility === 'hidden' || Number(style?.opacity) === 0) return false
  }
  return true
}
function busy(page: Document): boolean {
  return !!page.activeElement?.matches('input,textarea,[contenteditable="true"]')
}
function nextFrame(signal: AbortSignal): Promise<void> {
  return new Promise(resolve => {
    let frame = 0
    const done = () => { cancelAnimationFrame(frame); clearTimeout(timer); signal.removeEventListener('abort',done); resolve() }
    const timer = setTimeout(done,250)
    frame = requestAnimationFrame(done)
    signal.addEventListener('abort',done,{once:true})
    if (signal.aborted) done()
  })
}

interface ColorVerbsWindow {
  page: Document
  current: () => boolean
  openSettings: (section: Section, signal: AbortSignal) => Promise<'applied'|'pending'|'unavailable'>
  frame: (signal: AbortSignal) => Promise<void>
}

function sectionFor(action: ColorVerbsAction): Section {
  return action.kind.startsWith('tool-color-') ? 'appearance' : 'working-verbs'
}
function panelFor(page: Document): HTMLElement | undefined {
  const panels = [...page.querySelectorAll<HTMLElement>('[data-working-verbs-settings-panel]')].filter(drawn)
  return panels.length === 1 ? panels[0] : undefined
}
function toolControl(section: HTMLElement, action: Extract<ColorVerbsAction,{kind:'tool-color-set'|'tool-color-reset'|'tool-color-reset-all'}>): HTMLElement | undefined {
  const controls = [...section.querySelectorAll<HTMLElement>('[data-color-verbs-control]')]
  if (action.kind === 'tool-color-reset-all') return controls.filter(node => node.dataset.colorVerbsControl === 'tool-reset-all').length === 1 ? controls.find(node => node.dataset.colorVerbsControl === 'tool-reset-all') : undefined
  if (action.kind === 'tool-color-reset') {
    const matches = controls.filter(node => node.dataset.colorVerbsControl === 'tool-reset' && node.dataset.colorVerbsTool === action.tool)
    return matches.length === 1 ? matches[0] : undefined
  }
  const matches = controls.filter(node => node.dataset.colorVerbsControl === 'tool-color' && node.dataset.colorVerbsTool === action.tool)
  if (matches.length === 1) return matches[0]
  if (matches.length > 1) return undefined
  const customName = controls.filter(node => node.dataset.colorVerbsControl === 'tool-name')
  return customName.length === 1 ? customName[0] : undefined
}
function workingControl(panel: HTMLElement, action: Extract<ColorVerbsAction,{kind:'working-verbs-set'|'working-verbs-reset'}>): HTMLElement | undefined {
  const controls = [...panel.querySelectorAll<HTMLElement>('[data-color-verbs-control]')]
  if (action.kind === 'working-verbs-reset') {
    const matches = controls.filter(node => node.dataset.colorVerbsControl === 'working-verbs-reset')
    return matches.length === 1 ? matches[0] : undefined
  }
  const matches = controls.filter(node => node.dataset.colorVerbsControl === 'working-verbs-list' && node.dataset.colorVerbsAction === action.action)
  return matches.length === 1 ? matches[0] : undefined
}
function focus(page: Document, control: HTMLElement, current: () => boolean): boolean {
  if (!drawn(control) || !current() || page.activeElement !== control && busy(page)) return false
  control.scrollIntoView({block:'nearest',inline:'nearest'})
  control.focus({preventScroll:true})
  return current() && page.hasFocus() && page.activeElement === control && drawn(control)
}

/** Focus a named editor control only. The native editor remains the sole writer and keeps its version-aware sync. */
export async function applyMountedColorVerbsSettings(action: ColorVerbsAction, signal: AbortSignal, window: ColorVerbsWindow): Promise<ColorVerbsReceipt> {
  const reply = (status: Status): ColorVerbsReceipt => ({...action,status})
  const handoff = (): ColorVerbsReceipt => ({...action,status:'pending',result:{handoff:true}})
  const {page,current,openSettings,frame} = window
  if (!isColorVerbsAction(action) || signal.aborted || !current()) return reply('unavailable')

  const sectionName = sectionFor(action)
  let section = mountedSettingsTarget(page,sectionName)
  let panel = action.kind.startsWith('working-verbs-') ? panelFor(page) : undefined
  // An already-open editor is a safe target even though the normal settings opener declines all modal overlays.
  const alreadyOpen = action.kind.startsWith('working-verbs-') && panel && workingControl(panel,action as Extract<ColorVerbsAction,{kind:'working-verbs-set'|'working-verbs-reset'}>)
  if (!alreadyOpen) {
    if (busy(page)) return reply('pending')
    const opened = await openSettings(sectionName,signal)
    if (opened !== 'applied') return reply(opened === 'pending' ? 'pending' : 'unavailable')
    if (signal.aborted || !current()) return reply('unavailable')
    section = mountedSettingsTarget(page,sectionName)
    if (!section || !drawn(section)) return reply('unavailable')
  }

  if (action.kind === 'tool-color-set' || action.kind === 'tool-color-reset' || action.kind === 'tool-color-reset-all') {
    if (!section || !drawn(section)) return reply('unavailable')
    const editor = unique(section,'details[data-color-verbs-editor]') as HTMLDetailsElement | undefined
    if (!editor || !drawn(editor)) return reply('unavailable')
    if (!editor.open) {
      if (busy(page)) return reply('pending')
      editor.open = true
      await frame(signal)
    }
    if (signal.aborted || !current() || mountedSettingsTarget(page,sectionName) !== section) return reply('unavailable')
    const control = toolControl(section,action)
    if (!control) return reply('unavailable')
    return focus(page,control,current) ? handoff() : reply(busy(page) ? 'pending' : 'unavailable')
  }

  if (!section || !drawn(section)) return reply('unavailable')
  panel = panelFor(page)
  if (!panel) {
    const edit = unique(section,'[data-color-verbs-control="working-verbs-open"]')
    if (!drawn(edit)) return reply('unavailable')
    if (busy(page)) return reply('pending')
    edit.click()
    await frame(signal)
    if (signal.aborted || !current() || mountedSettingsTarget(page,sectionName) !== section) return reply('unavailable')
    panel = panelFor(page)
  }
  if (!panel || !drawn(panel)) return reply('pending')
  const control = workingControl(panel,action)
  if (!control) return reply('unavailable')
  return focus(page,control,current) ? handoff() : reply(busy(page) ? 'pending' : 'unavailable')
}

export async function applyColorVerbsSettings(action: ColorVerbsAction, signal: AbortSignal): Promise<ColorVerbsReceipt> {
  const reply = (status: Status): ColorVerbsReceipt => ({...action,status})
  if (!isColorVerbsAction(action) || signal.aborted || typeof document === 'undefined') return reply('unavailable')
  const host = hostStore.getState()
  const current = () => !signal.aborted && !document.hidden && document.hasFocus() && !!host.home && hostStore.getState().link === 'open' &&
    hostStore.getState().home === host.home && hostStore.getState().epoch === host.epoch
  if (!current()) return reply('unavailable')
  return applyMountedColorVerbsSettings(action,signal,{
    page:document,current,frame:nextFrame,
    openSettings:async section => {
      const receipt = await applyLiveSettings({kind:'open-settings',section},signal)
      return receipt.status === 'stale' ? 'unavailable' : receipt.status
    },
  })
}
