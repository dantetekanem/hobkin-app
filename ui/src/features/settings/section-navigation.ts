import { SETTINGS_SECTION_LABELS, type SettingsSection } from '#shared/protocol/ui-drive-settings.ts'
export { SETTINGS_SECTION_LABELS, settingsSection, type SettingsSection } from '#shared/protocol/ui-drive-settings.ts'

/** Only the active settings screen's mounted contents count. A motion exit can retain an old screen. */
export function mountedSettingsTarget(page: Document, section?: SettingsSection): HTMLElement | undefined {
  const owner = page.querySelector('[data-active-canvas-screen="settings"]')
  const roots = owner?.querySelectorAll<HTMLElement>('[data-canvas-screen="settings"] > [data-ui-drive-content="settings"] > [data-settings-root]')
  if (roots?.length !== 1) return
  const root = roots[0]!
  if (!section) return root
  const matches = [...root.querySelectorAll<HTMLElement>('section[aria-label]')]
    .filter(node => node.getAttribute('aria-label') === SETTINGS_SECTION_LABELS[section])
  return matches.length === 1 ? matches[0] : undefined
}

function drawn(node: HTMLElement) {
  if (!node.isConnected || !node.getClientRects().length || node.closest('[inert], [hidden], [aria-hidden="true"], [data-base-ui-inert]')) return false
  for (let current: HTMLElement | null = node; current; current = current.parentElement) {
    const style = current.ownerDocument.defaultView?.getComputedStyle(current)
    if (style?.visibility === 'hidden' || style?.display === 'none' || Number(style?.opacity) === 0) return false
  }
  return true
}

/** Confirmation is a committed and visible focus target, not the view store's intended screen. */
export function focusMountedSettings(page: Document, section?: SettingsSection): boolean {
  if (page.hidden || !page.hasFocus()) return false
  const target = mountedSettingsTarget(page, section)
  if (!target || !drawn(target)) return false
  const scroller = target.closest<HTMLElement>('[data-settings-scroller]') ?? target.closest<HTMLElement>('[data-settings-root]')
  if (!scroller) return false
  if (section) {
    // Move the settings scroller only, never an ancestor that clips the animated canvas.
    const card = target.getBoundingClientRect(), area = scroller.getBoundingClientRect()
    scroller.scrollTop += card.top - area.top - Math.max(0, (area.height - card.height) / 2)
  }
  const rect = target.getBoundingClientRect(), bounds = scroller.getBoundingClientRect()
  const viewport = page.defaultView
  if (!(rect.right > Math.max(bounds.left, 0) && rect.left < Math.min(bounds.right, viewport?.innerWidth ?? Infinity) &&
    rect.bottom > Math.max(bounds.top, 0) && rect.top < Math.min(bounds.bottom, viewport?.innerHeight ?? Infinity))) return false
  target.focus({ preventScroll: true })
  return page.hasFocus() && page.activeElement === target && mountedSettingsTarget(page, section) === target && drawn(target)
}
