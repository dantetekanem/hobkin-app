/** Closed v1 allowlist. A new integration, host command or nudge destination does not extend CLI authority. */
const screens = ['home', 'reports', 'routines', 'actions', 'work', 'settings', 'integrations'] as const

/** An opt-in window can attest a view or navigate. Ref clicks only activate reviewed shell navigation. */
export type UiDriveAction = { kind: 'state' } | { kind: 'read'; within?: string } | { kind: 'open'; screen: typeof screens[number] } | { kind: 'click'; ref: string }

export function isUiDriveScreen(value: unknown): value is typeof screens[number] {
  return screens.some(screen => screen === value)
}

export interface UiDriveControl {
  ref: string
  role: string
  /** A reviewed control label, never its value or surrounding page text. */
  label: string
  disabled: boolean
}

export interface UiDriveView {
  screen: string
  revision: number
  visible: boolean
  focus: string | null
  overlay: string | null
  selection: string | null
  controls?: UiDriveControl[]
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
    default: return false
  }
}

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)
const keys = (v: Record<string, unknown>, ...allowed: string[]) => Object.keys(v).length === allowed.length && allowed.every(key => Object.hasOwn(v, key))
const identifier = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9._:-]{0,127}$/.test(v)
const identifierOrNull = (v: unknown) => v === null || identifier(v)

export function isUiDriveView(value: unknown): value is UiDriveView {
  if (!record(value)) return false
  const fields = ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection']
  if ((!keys(value, ...fields) && !keys(value, ...fields, 'controls')) || !identifier(value.screen)
      || !Number.isSafeInteger(value.revision) || (value.revision as number) < 0 || typeof value.visible !== 'boolean'
      || !identifierOrNull(value.focus) || !identifierOrNull(value.overlay) || !identifierOrNull(value.selection)) return false
  if (!Object.hasOwn(value, 'controls')) return true
  if (!Array.isArray(value.controls) || value.controls.length > 128) return false
  const refs = new Set<string>()
  return value.controls.every((control: unknown) => {
    if (!record(control) || !keys(control, 'ref', 'role', 'label', 'disabled') || !isUiDriveRef(control.ref) || refs.has(control.ref)
        || !identifier(control.role) || typeof control.disabled !== 'boolean' || typeof control.label !== 'string' || !control.label.trim()
        || control.label.length > 128 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(control.label)) return false
    refs.add(control.ref)
    return true
  })
}
