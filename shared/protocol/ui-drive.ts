/** Closed v1 allowlist. A new integration, host command or nudge destination does not extend CLI authority. */
const screens = ['home', 'reports', 'routines', 'actions', 'work', 'settings', 'integrations'] as const

/** An opt-in window can attest a view or navigate. Ref clicks only activate reviewed shell navigation. */
export const UI_DRIVE_ID_TARGETS = ['agent', 'digest', 'project', 'proof', 'review', 'canvas', 'report', 'routine', 'integration'] as const
export const UI_DRIVE_SIMPLE_TARGETS = [...screens, 'mind', 'world', 'spotlight', 'shortcuts'] as const
export const UI_DRIVE_MENUS = ['screens', 'agents', 'dock'] as const
export const UI_DRIVE_PANES = ['chat', 'dock', 'canvas', 'agent'] as const
export const UI_DRIVE_KEYS = ['Escape', 'Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Space'] as const
export const UI_DRIVE_DIRECTIONS = ['up', 'down', 'left', 'right'] as const
export const UI_DRIVE_GESTURES = ['click', 'choose', 'type', 'press', 'scroll', 'hover', 'drag'] as const
export type UiDriveGesture = typeof UI_DRIVE_GESTURES[number]
export type UiDriveSurface = 'menu' | 'spotlight' | 'shortcuts'
export const UI_DRIVE_EFFECTS = ['menu-choose', 'choose', 'search', 'back', 'leave', 'menu-close', 'type', 'press', 'hover', 'scroll'] as const
export type UiDriveEffect = typeof UI_DRIVE_EFFECTS[number]
export type UiDriveShellAction =
  | { kind: 'shell'; op: 'menu-list' | 'menu-close' | 'back' | 'forward' | 'trail' | 'leave' | 'spotlight' }
  | { kind: 'shell'; op: 'menu-open'; id: string }
  | { kind: 'shell'; op: 'menu-choose' | 'hover'; ref: string }
  | { kind: 'shell'; op: 'focus'; pane: typeof UI_DRIVE_PANES[number] }
  | { kind: 'shell'; op: 'search'; text: string }
  | { kind: 'shell'; op: 'open-target'; target: typeof UI_DRIVE_SIMPLE_TARGETS[number]; id?: never }
  | { kind: 'shell'; op: 'open-target'; target: typeof UI_DRIVE_ID_TARGETS[number]; id: string }
  | { kind: 'shell'; op: 'choose'; ref: string; value: string }
  | { kind: 'shell'; op: 'type'; ref: string; text: string }
  | { kind: 'shell'; op: 'press'; ref: string; key: typeof UI_DRIVE_KEYS[number] }
  | { kind: 'shell'; op: 'scroll'; ref: string; direction: typeof UI_DRIVE_DIRECTIONS[number] }
  | { kind: 'shell'; op: 'drag'; from: string; to: string }
export type UiDriveAction = { kind: 'state' } | { kind: 'read'; within?: string } | { kind: 'open'; screen: typeof screens[number] } | { kind: 'click'; ref: string } | UiDriveShellAction

export function isUiDriveScreen(value: unknown): value is typeof screens[number] {
  return screens.some(screen => screen === value)
}

export interface UiDriveControl {
  ref: string
  role: string
  /** A reviewed control label, never its value or surrounding page text. */
  label: string
  disabled: boolean
  gestures?: UiDriveGesture[]
}

/** Read-only semantic observations; none of these IDs can be dispatched as actions. */
export const UI_DRIVE_OVERLAYS = ['setup', 'tour', 'voice', 'veil', 'dialog', 'menu', 'submenu', 'popover', 'select', 'spotlight', 'closing-spotlight', 'native-browser', 'detail', 'shortcuts', 'question', 'detail-workload', 'detail-queue', 'detail-new-project', 'detail-discover', 'detail-decided'] as const
export type UiDriveOverlay = typeof UI_DRIVE_OVERLAYS[number]
export const UI_DRIVE_TABS = [...screens, 'reviews', 'numbers'] as const
export type UiDriveTab = typeof UI_DRIVE_TABS[number]
export const UI_DRIVE_ENTITY_KINDS = [...UI_DRIVE_ID_TARGETS, 'action'] as const
export type UiDriveEntityKind = typeof UI_DRIVE_ENTITY_KINDS[number]
export const UI_DRIVE_OBSERVED_CONTROLS = ['reports-kind-all', 'reports-kind-scheduled', 'reports-kind-done', 'report-full'] as const
export type UiDriveObservedControl = typeof UI_DRIVE_OBSERVED_CONTROLS[number]
export interface UiDriveControlState {
  id: UiDriveObservedControl
  enabled: boolean
  checked?: boolean | 'mixed'
  expanded?: boolean
  selected?: boolean
}

export interface UiDriveView {
  screen: string
  revision: number
  visible: boolean
  focus: string | null
  overlay: string | null
  selection: string | null
  controls?: UiDriveControl[]
  /** Ordered outermost to innermost; repeated kinds represent distinct nested layers. */
  overlayStack?: UiDriveOverlay[]
  selectedTab?: UiDriveTab
  selectedEntity?: { kind: UiDriveEntityKind; id: string }
  focusedControl?: UiDriveObservedControl
  controlStates?: UiDriveControlState[]
  /** Only named, reviewed overlays. Controls belong to this surface, never the screen behind it. */
  surface?: UiDriveSurface
  /** Set only on a successful observed action of this kind, not on subsequent reads. */
  effect?: UiDriveEffect
  menu?: string
  menus?: { id: string; label: string }[]
  /** Oldest place first, current screen last. */
  trail?: { screen: string; selection: string | null }[]
}

export const UI_DRIVE_TIMEOUT_MS = 5000

/** Never part of a snapshot or catch-up. `home` uses this socket's hello spelling. */
export interface UiDriveRequest {
  type: 'ui-request'
  id: string
  windowId: string
  home: string
  /** Same-machine absolute Unix time in milliseconds. The window must refuse expired requests. */
  expiresAt: number
  action: UiDriveAction
}

export type UiDriveReceipt = { type: 'ui-receipt'; id: string } & (
  | { ok: true; view: UiDriveView }
  | { ok: false; error: { code: string; message: string } }
)

/** Only the rendering window interprets a ref. No trimming, selector syntax, or coercion. */
export function isUiDriveRef(value: unknown): value is string {
  return typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[^\x21-\x7e]/.test(value)
}

export function isUiDriveAction(value: unknown): value is UiDriveAction {
  if (!record(value)) return false
  switch (value.kind) {
    case 'state': return keys(value, 'kind')
    case 'read': return keys(value, 'kind') || (keys(value, 'kind', 'within') && isUiDriveRef(value.within))
    case 'open': return keys(value, 'kind', 'screen') && isUiDriveScreen(value.screen)
    case 'click': return keys(value, 'kind', 'ref') && isUiDriveRef(value.ref)
    case 'shell': return isUiDriveShellAction(value)
    default: return false
  }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keys = (v: Record<string, unknown>, ...allowed: string[]) => Object.keys(v).length === allowed.length && allowed.every(key => Object.hasOwn(v, key))
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v)
const identifierOrNull = (v: unknown) => v === null || identifier(v)
const printable = (v: unknown, min: number, max: number): v is string => typeof v === 'string' && v.length >= min && v.length <= max && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v)
const oneOf = (values: readonly string[], v: unknown) => values.some(value => value === v)
const surfaces = ['menu', 'spotlight', 'shortcuts'] as const

function isUiDriveShellAction(v: Record<string, unknown>): boolean {
  const only = (...fields: string[]) => keys(v, 'kind', 'op', ...fields)
  const ref = (...fields: string[]) => only('ref', ...fields) && isUiDriveRef(v.ref)
  switch (v.op) {
    case 'menu-list': case 'menu-close': case 'back': case 'forward': case 'trail': case 'leave': case 'spotlight': return only()
    case 'menu-open': return only('id') && identifier(v.id)
    case 'menu-choose': case 'hover': return ref()
    case 'focus': return only('pane') && oneOf(UI_DRIVE_PANES, v.pane)
    case 'search': return only('text') && printable(v.text, 0, 256)
    case 'open-target': return (only('target', 'id') && oneOf(UI_DRIVE_ID_TARGETS, v.target) && identifier(v.id)) || (only('target') && oneOf(UI_DRIVE_SIMPLE_TARGETS, v.target))
    case 'choose': return ref('value') && printable(v.value, 1, 128)
    case 'type': return ref('text') && printable(v.text, 1, 4096)
    case 'press': return ref('key') && oneOf(UI_DRIVE_KEYS, v.key)
    case 'scroll': return ref('direction') && oneOf(UI_DRIVE_DIRECTIONS, v.direction)
    case 'drag': return only('from', 'to') && isUiDriveRef(v.from) && isUiDriveRef(v.to) && v.from !== v.to
    default: return false
  }
}

export function isUiDriveView(value: unknown): value is UiDriveView {
  if (!record(value)) return false
  const fields = ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection']
  if (!fields.every(field => Object.hasOwn(value, field)) || Object.keys(value).some(key => ![...fields, 'controls', 'surface', 'menu', 'menus', 'trail', 'effect', 'overlayStack', 'selectedTab', 'selectedEntity', 'focusedControl', 'controlStates'].includes(key)) || !identifier(value.screen)
      || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 || typeof value.visible !== 'boolean'
      || !identifierOrNull(value.focus) || !identifierOrNull(value.overlay) || !identifierOrNull(value.selection)) return false
  if (Object.hasOwn(value, 'overlayStack') && (!Array.isArray(value.overlayStack) || value.overlayStack.length > 16 || !value.overlayStack.every(kind => oneOf(UI_DRIVE_OVERLAYS, kind)))) return false
  const stack = Array.isArray(value.overlayStack) ? value.overlayStack : []
  if (stack.length && value.surface !== undefined && (stack.length !== 1 || stack[0] !== value.surface)) return false
  if (Object.hasOwn(value, 'selectedTab') && !oneOf(UI_DRIVE_TABS, value.selectedTab)) return false
  if (Object.hasOwn(value, 'selectedEntity') && (!record(value.selectedEntity) || !keys(value.selectedEntity, 'kind', 'id') || !oneOf(UI_DRIVE_ENTITY_KINDS, value.selectedEntity.kind) || !identifier(value.selectedEntity.id))) return false
  if (Object.hasOwn(value, 'controlStates')) {
    if (!Array.isArray(value.controlStates) || value.controlStates.length > UI_DRIVE_OBSERVED_CONTROLS.length) return false
    const ids = new Set<unknown>()
    for (const state of value.controlStates) {
      if (!record(state) || !Object.hasOwn(state, 'id') || !Object.hasOwn(state, 'enabled') || !oneOf(UI_DRIVE_OBSERVED_CONTROLS, state.id) || ids.has(state.id) || typeof state.enabled !== 'boolean' || Object.keys(state).some(key => !['id', 'enabled', 'checked', 'expanded', 'selected'].includes(key))) return false
      if (Object.hasOwn(state, 'checked') && typeof state.checked !== 'boolean' && state.checked !== 'mixed') return false
      for (const key of ['expanded', 'selected']) if (Object.hasOwn(state, key) && typeof state[key] !== 'boolean') return false
      ids.add(state.id)
    }
  }
  if (Object.hasOwn(value, 'focusedControl') && (!oneOf(UI_DRIVE_OBSERVED_CONTROLS, value.focusedControl) || !Array.isArray(value.controlStates) || !value.controlStates.some(state => state.id === value.focusedControl))) return false
  if (Object.hasOwn(value, 'effect') && !oneOf(UI_DRIVE_EFFECTS, value.effect)) return false
  if (Object.hasOwn(value, 'surface')) {
    if (!oneOf(surfaces, value.surface) || (value.surface !== value.overlay && !(value.surface === 'menu' && value.overlay === null))) return false
  }
  if (value.surface === 'menu') { if (!oneOf(UI_DRIVE_MENUS, value.menu)) return false }
  else if (Object.hasOwn(value, 'menu')) return false
  if (Object.hasOwn(value, 'menus')) {
    if (value.overlay !== null || !Array.isArray(value.menus) || value.menus.length > UI_DRIVE_MENUS.length) return false
    const ids = new Set<string>()
    if (!value.menus.every((menu: unknown) => {
      if (!record(menu) || !keys(menu, 'id', 'label') || !identifier(menu.id) || !oneOf(UI_DRIVE_MENUS, menu.id) || !printable(menu.label, 1, 128) || !menu.label.trim() || ids.has(menu.id)) return false
      ids.add(menu.id)
      return true
    })) return false
  }
  if (Object.hasOwn(value, 'trail')) {
    if (!Array.isArray(value.trail) || value.trail.length < 1 || value.trail.length > 6 || !value.trail.every((stop: unknown) => record(stop) && keys(stop, 'screen', 'selection') && identifier(stop.screen) && identifierOrNull(stop.selection))) return false
    const current = value.trail.at(-1)
    if (current.screen !== value.screen || current.selection !== value.selection) return false
  }
  if (!Object.hasOwn(value, 'controls')) return true
  if (!Array.isArray(value.controls) || value.controls.length > 128) return false
  const refs = new Set<string>()
  return value.controls.every((control: unknown) => {
    if (!record(control) || (!keys(control, 'ref', 'role', 'label', 'disabled') && !keys(control, 'ref', 'role', 'label', 'disabled', 'gestures')) || !isUiDriveRef(control.ref) || refs.has(control.ref)
        || !identifier(control.role) || typeof control.disabled !== 'boolean' || !printable(control.label, 1, 128) || !control.label.trim()) return false
    if (Object.hasOwn(control, 'gestures') && (!Array.isArray(control.gestures) || control.gestures.length > UI_DRIVE_GESTURES.length || new Set(control.gestures).size !== control.gestures.length || !control.gestures.every((gesture: unknown) => oneOf(UI_DRIVE_GESTURES, gesture)))) return false
    refs.add(control.ref)
    return true
  })
}
