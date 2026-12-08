import type { UiDriveAction } from '#shared/protocol/ui-drive.ts'
import { useSetup } from '@/features/onboarding/store.ts'
import { hostStore } from '@/lib/host/client.ts'
import { useTour } from '@/features/tour/store.ts'
import { useVoice } from '@/features/voice/store.ts'
import { mountedShell } from './shell-window.ts'
import { createUiDrive, type UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Screen = Extract<UiDriveAction, { kind: 'open' }>['screen']
const TABS = [ ['home', 'Home'], ['reports', 'Reports'], ['routines', 'Routines'], ['actions', 'Action Items'], ['work', 'Work'] ] as const
const CONTEXTUAL = new Set(['connect', 'world', 'yolo', 'ludicrous', 'project', 'proof', 'agent', 'mind', 'digest', 'review', 'settings', 'integrations', 'skills', 'extensions', 'memory', 'canvas'])
const screenOf = (key: string) => {
  if (key.startsWith('agent:')) return 'agent'
  if (key.startsWith('project:')) return 'project'
  return TABS.some(([id]) => id === key) || CONTEXTUAL.has(key) ? key : 'integration-screen'
}

/** No DOM text, arbitrary ARIA labels, user input or embedded document access. Only fixed shell-owned selectors. */
function drawn(element: Element | null | undefined): element is HTMLElement {
  if (!element?.isConnected || !element.ownerDocument.defaultView || element.getClientRects().length === 0) return false
  const { defaultView: win } = element.ownerDocument
  const bounds = element.getBoundingClientRect()
  let left = Math.max(bounds.left, 0), right = Math.min(bounds.right, win.innerWidth)
  let top = Math.max(bounds.top, 0), bottom = Math.min(bounds.bottom, win.innerHeight)
  for (let ancestor: Element | null = element; ancestor; ancestor = ancestor.parentElement) {
    if (ancestor.matches('[hidden], [aria-hidden="true"], [inert], [data-base-ui-inert], [data-ending-style]')) return false
    const style = win.getComputedStyle(ancestor)
    if (style.display === 'none' || style.visibility !== 'visible' || Number(style.opacity) === 0) return false
    if (ancestor !== element && (style.overflowX !== 'visible' || style.overflowY !== 'visible')) {
      const rect = ancestor.getBoundingClientRect()
      if (style.overflowX !== 'visible') { left = Math.max(left, rect.left); right = Math.min(right, rect.right) }
      if (style.overflowY !== 'visible') { top = Math.max(top, rect.top); bottom = Math.min(bottom, rect.bottom) }
    }
  }
  return right > left && bottom > top
}

function reachable(element: HTMLElement): boolean {
  const bounds = element.getBoundingClientRect()
  const hit = element.ownerDocument.elementFromPoint((bounds.left + bounds.right) / 2, (bounds.top + bounds.bottom) / 2)
  return hit !== null && element.contains(hit)
}

function protectedOverlay(page: Document): string | null {
  if (useSetup.getState().open) return 'setup'
  if (useTour.getState().open) return 'tour'
  if (useVoice.getState().open) return 'voice'
  const view = useView.getState()
  if (view.veil) return 'veil'
  const spotlight = page.querySelector('[data-spotlight][role="dialog"]')
  const dialogs = [...page.querySelectorAll('[role="dialog"], [role="alertdialog"], dialog[open]')]
  // A second dialog/list owns its own controls, even when its portal sits inside Spotlight.
  if (dialogs.some(element => element !== spotlight && (element.matches('dialog[open]') || drawn(element) || (element.getClientRects().length > 0 && element.hasAttribute('data-starting-style')))) || page.getElementById('root')?.hasAttribute('data-base-ui-inert')) return 'dialog'
  const list = spotlight?.querySelector('[role="listbox"][aria-label="Found"]')
  const menus = [...page.querySelectorAll('[role="menu"], [role="listbox"]')].some(element => element !== list && !element.matches('[data-agents-dock]') && drawn(element))
  if (menus || (page.activeElement?.matches('[role="combobox"][aria-expanded="true"]') && page.activeElement !== spotlight?.querySelector('input[role="combobox"]'))) return 'menu'
  if (view.spotlight) return 'spotlight'
  if (spotlight?.isConnected) return 'closing-spotlight'
  return null
}

function focusedPane(page: Document, section: Element | undefined, overlay: string | null): string | null {
  const active = page.activeElement
  if (!page.hasFocus() || !active || active === page.body || active === page.documentElement || !drawn(active)) return null
  if (active.closest('[role="dialog"], [role="alertdialog"], dialog[open], [role="menu"], [role="listbox"]:not([data-agents-dock])') && overlay) return 'overlay'
  if (active.matches('iframe')) return 'web-page'
  if (active.closest('[data-agent-input]')) return 'agent-chat'
  if (active.closest('[data-canvas-board], [data-canvas-controls]')) return 'canvas'
  if (active.closest('[data-screen-menu]')) return 'menu'
  if (active.closest('[data-agents-dock]')) return 'agents'
  if (active.closest('[data-chat-side]')) return 'chat'
  if (section?.contains(active)) return 'screen'
  return null
}

/** Read the current owner declared by Canvas. The content marker only exists inside its successful Suspense boundary. */
function observe(page: Document): UiDriveObservation {
  const main = page.querySelector<HTMLElement>('[data-active-canvas-screen]')
  const key = main?.dataset.activeCanvasScreen
  const screen = key ? screenOf(key) : 'unavailable'
  const section = key && main ? [...main.querySelectorAll<HTMLElement>('[data-canvas-screen]')].find(element => element.dataset.canvasScreen === key) : undefined
  const content = section?.querySelector<HTMLElement>(':scope > [data-ui-drive-content]')
  const visible = page.visibilityState === 'visible' && Boolean(main?.isConnected)
  // Draft/confirmation owners publish only a boolean marker, never their inputs. The feature can also have
  // its own detail keyboard handler without using role=dialog (Integrations / Skills).
  const hold = content?.querySelector('[data-ui-drive-hold], [data-detail]')
  const native = visible && [...page.querySelectorAll('[data-canvas-browser-area]')].some(drawn)
  const overlay = !visible ? null : native ? 'native-browser' : hold ? 'detail' : protectedOverlay(page)
  const owner = visible && drawn(content) ? content : null
  const controls: UiDriveObservation['controls'] = []
  const add = (scope: ParentNode | null | undefined, selector: string, key: Screen, label: string) => {
    const element = scope?.querySelector<HTMLButtonElement>(selector)
    if (!drawn(element)) return
    const role = element.getAttribute('role')
    if (role !== null && role !== 'button') return
    const disabled = element.disabled || element.getAttribute('aria-disabled') === 'true'
    if (!disabled && !reachable(element)) return
    controls.push({ key, owner: element, role: 'button', label, disabled })
  }
  if (owner && !overlay && screen !== 'connect') {
    const nav = main?.querySelector('[data-screen-menu] nav[aria-label="Screens"]')
    for (const [id, label] of TABS) add(nav, `button[data-ui-drive-tab="${id}"]`, id, label)
    add(page.querySelector('[data-chat-side]'), 'button[aria-label="Settings"]', 'settings', 'Settings')
    if (screen === 'settings') add(owner, 'button[data-opens="integrations"]', 'integrations', 'Integrations')
  }
  const selected = owner?.firstElementChild?.getAttribute('data-ui-drive-selection') ?? null
  const agent = screen === 'agent' && key?.startsWith('agent:') ? key.slice(6) : null
  const showingAgent = agent && [...(owner?.querySelectorAll<HTMLElement>('[data-ui-drive-shown-agent], [data-agent-pane]') ?? [])].some(node => (node.dataset.uiDriveShownAgent ?? node.dataset.agentPane) === agent && drawn(node))
  const selection = selected ? `${screen}:${selected}` : showingAgent ? `agent:${agent}` : null
  // Command-I is a built-in app destination even while its Settings link is not drawn. Only offer the shortcut
  // while the real screen navigation is present and there is no overlay, sign-in screen or obscured canvas.
  const shortcuts: Screen[] = controls.some(control => control.key !== 'settings' && !control.disabled) ? ['integrations'] : []
  // The main's data key may change before Suspense has committed its actual destination.
  return { screen: content ? screen : 'unavailable', routeKey: content ? key : undefined, owner, visible, focus: visible ? focusedPane(page, section, overlay) : null, overlay, selection, controls, shortcuts }
}

/** Install once per authenticated UI socket. Its caller must dispose this adapter when the socket/owner changes. */
export function createMountedUiDrive(page: Document = document) {
  const shell = mountedShell(page, drawn, reachable)
  let takeover = 0
  return createUiDrive({
    observe: () => shell.inspect(observe(page)),
    shell: shell.shell, takeover: () => takeover,
    currentScreen: () => screenOf(useView.getState().screen),
    currentRoute: () => {
      const { screen, openAgent, project } = useView.getState()
      return screen === 'agent' ? `agent:${openAgent}` : screen === 'project' ? `project:${project}` : screen
    },
    subscribeView: useView.subscribe,
    navigate: (screen) => {
      const view = useView.getState()
      if (screen === 'settings') view.toggleSettings()
      else if (screen === 'integrations') view.toggleIntegrations()
      else view.openMenuScreen(screen)
    },
    watchObservation: (changed) => {
      const listeners = [useSetup.subscribe(changed), useTour.subscribe(changed), useVoice.subscribe(changed), hostStore.subscribe((next, prev) => {
        if (next.link !== prev.link || next.epoch !== prev.epoch || next.snapshotReady !== prev.snapshotReady || next.snapshot.connection !== prev.snapshot.connection ||
            next.snapshot.runs !== prev.snapshot.runs || next.snapshot.hobkins !== prev.snapshot.hobkins || next.work?.projects !== prev.work?.projects ||
            next.snapshot.reports !== prev.snapshot.reports || next.snapshot.schedules !== prev.snapshot.schedules) changed()
      })]
      // Attribute observation is restricted to shell ownership and entitlement, never text or input values.
      const observer = new MutationObserver(changed)
      observer.observe(page, { subtree: true, childList: true, attributes: true, attributeFilter: ['data-active-canvas-screen', 'data-ui-drive-content', 'data-ui-drive-selection', 'data-ui-drive-hold', 'data-detail', 'data-ui-drive-tab', 'data-spotlight-key', 'data-chosen', 'data-ui-drive-shown-agent', 'data-ui-drive-agent', 'data-agent-row', 'data-base-ui-inert', 'data-ending-style', 'aria-hidden', 'aria-disabled', 'aria-expanded', 'inert', 'hidden', 'disabled', 'role', 'open'] })
      const events = ['focusin', 'focusout', 'visibilitychange'] as const
      events.forEach(event => page.addEventListener(event, changed))
      const intentEvents = ['pointerdown','keydown','input'] as const
      const userIntent = () => { takeover++; shell.reset(); changed() }
      intentEvents.forEach(event => page.addEventListener(event, userIntent, true))
      const win = page.defaultView
      win?.addEventListener('focus', changed)
      win?.addEventListener('blur', userIntent)
      win?.addEventListener('resize', changed)
      return () => {
        observer.disconnect()
        listeners.forEach(stop => stop())
        events.forEach(event => page.removeEventListener(event, changed))
        win?.removeEventListener('focus', changed)
        win?.removeEventListener('blur', userIntent)
        intentEvents.forEach(event => page.removeEventListener(event, userIntent, true))
        win?.removeEventListener('resize', changed)
      }
    },
    wait: () => new Promise(resolve => setTimeout(resolve, 32)),
  })
}
