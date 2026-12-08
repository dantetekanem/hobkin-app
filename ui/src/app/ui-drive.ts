import { isUiDriveScreen, type UiDriveAction, type UiDriveView } from '#shared/protocol/ui-drive.ts'

type Screen = Extract<UiDriveAction, { kind: 'open' }>['screen']
type Control = { key: string; owner: object; role: string; label: string; disabled: boolean }
/** A synchronous observation of the mounted window, not a prediction from its routing store. */
export interface UiDriveObservation {
  screen: string
  /** Internal mounted route identity; never returned to the caller. */
  routeKey?: string
  owner: object | null
  visible: boolean
  focus: string | null
  overlay: string | null
  /** Internal identity only; the drive replaces it with an opaque selection token. */
  selection: string | null
  controls: Control[]
  /** A destination available via a named app navigation shortcut, rather than a rendered button. */
  shortcuts?: readonly Screen[]
}

interface WindowPort {
  observe(): UiDriveObservation
  currentScreen(): string
  currentRoute?(): string
  navigate(screen: Screen): void
  subscribeView(changed: () => void): () => void
  watchObservation?(changed: () => void): () => void
  wait(): Promise<void>
  now?: () => number
}

export type UiDriveResult = { ok: true; view: UiDriveView } | { ok: false; error: { code: string; message: string } }
const fail = (code: string, message: string): UiDriveResult => ({ ok: false, error: { code, message } })
const sameControl = (a: Control, b: Control) =>
  a.owner === b.owner && a.key === b.key && a.disabled === b.disabled && a.role === b.role && a.label === b.label
const same = (a: UiDriveObservation, b: UiDriveObservation) =>
  a.owner === b.owner && a.screen === b.screen && a.routeKey === b.routeKey && a.visible === b.visible && a.focus === b.focus && a.overlay === b.overlay &&
  a.selection === b.selection && a.controls.length === b.controls.length && a.controls.every((control, index) => sameControl(control, b.controls[index]!))

/** One drive per authenticated window epoch. Disposal revokes every ref and pending navigation. */
export function createUiDrive(port: WindowPort) {
  const epoch = crypto.randomUUID()
  let revision = 0
  let selectionNumber = 0
  let selectionIdentity: string | null = null
  let previous: UiDriveObservation | undefined
  const currentRoute = port.currentRoute ?? port.currentScreen
  let route = currentRoute()
  let routeChanges = 0
  let disposed = false
  let busy = false
  const refs = new Map<string, Control>()
  const revoke = () => { revision++; refs.clear() }
  const capture = () => {
    const next = port.observe()
    if (previous && !same(previous, next)) revoke()
    if (next.selection !== selectionIdentity) {
      selectionIdentity = next.selection
      selectionNumber++
    }
    previous = next
    return next
  }
  const stopRoute = port.subscribeView(() => {
    const next = currentRoute()
    if (next !== route) { route = next; routeChanges++; revoke() }
    else if (!disposed && (busy || refs.size > 0)) capture()
  })
  // Passive window changes matter while navigation is pending or refs have been entitled; other reads capture on demand.
  const stopObservation = port.watchObservation?.(() => { if (!disposed && (busy || refs.size > 0)) capture() })
  const dispose = () => {
    if (disposed) return
    disposed = true
    refs.clear()
    stopRoute()
    stopObservation?.()
  }
  const viewOf = (observation: UiDriveObservation): UiDriveView => ({
    screen: observation.screen, revision, visible: observation.visible, focus: observation.focus,
    overlay: observation.overlay, selection: observation.selection === null ? null : `${epoch}:selection:${selectionNumber}`,
  })
  const canRead = (observation: UiDriveObservation) => observation.visible && observation.owner !== null && !observation.overlay
  const stale = () => fail('stale', 'The window or its view has changed.')
  const unavailable = () => fail('unavailable', 'The screen or navigation is not currently available.')
  const now = port.now ?? Date.now

  async function run(action: UiDriveAction, signal?: AbortSignal): Promise<UiDriveResult> {
    if (disposed || signal?.aborted) return stale()
    if (busy) return fail('unavailable', 'A window navigation is already in progress.')
    const before = capture()
    if (action.kind === 'state') return { ok: true, view: viewOf(before) }
    if (action.kind === 'read') {
      const view = viewOf(before)
      if (action.within !== undefined) {
        const control = refs.get(action.within)
        if (!control || !canRead(before)) return stale()
        return { ok: true, view: { ...view, controls: [{ ref: action.within, role: control.role, label: control.label, disabled: control.disabled }] } }
      }
      if (!before.visible || (!before.owner && !before.overlay)) return unavailable()
      const controls = canRead(before) ? before.controls.map((control, index) => {
        const ref = `${epoch}:${revision}:${index}`
        refs.set(ref, { ...control })
        return { ref, role: control.role, label: control.label, disabled: control.disabled }
      }) : []
      return { ok: true, view: { ...view, controls } }
    }
    let screen: Screen
    if (action.kind === 'click') {
      // No caller-supplied route, DOM action or shortcut: only the exact previously read control
      // still entitled in this synchronous observation may resolve to a named destination.
      const issued = refs.get(action.ref)
      if (!issued || !canRead(before) || !before.controls.some(control => sameControl(control, issued))) return stale()
      if (issued.disabled || issued.role !== 'button' || !isUiDriveScreen(issued.key)) return unavailable()
      screen = issued.key
    } else screen = action.screen
    if (!canRead(before) || before.screen !== port.currentScreen() || (before.routeKey !== undefined && before.routeKey !== currentRoute())) return unavailable()
    if (before.screen === screen) return { ok: true, view: viewOf(before) }
    if (!before.controls.some(control => control.key === screen && !control.disabled) && !before.shortcuts?.includes(screen)) return unavailable()
    busy = true
    const routeAt = routeChanges
    const deadline = now() + 2500
    try {
      port.navigate(screen)
      do {
        if (disposed || signal?.aborted || routeChanges > routeAt + 1 || port.currentScreen() !== screen) return stale()
        const after = capture()
        if (!after.visible || after.overlay) return unavailable()
        if (after.screen === before.screen && after.owner !== null && after.owner !== before.owner) return stale()
        if (after.screen === screen && after.owner !== null && (after.routeKey === undefined || after.routeKey === currentRoute())) return { ok: true, view: viewOf(after) }
        await port.wait()
      } while (now() < deadline)
      return fail('timeout', 'The requested screen was not observed mounted in time.')
    } finally {
      busy = false
    }
  }
  return { run, dispose }
}
