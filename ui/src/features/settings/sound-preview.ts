import type { SoundPreviewResult } from 'hobkin/src/cli/sound-preview-contract.mjs'
import { previewSound } from '../sound/index.ts'
import { mountedSettingsTarget } from './section-navigation.ts'

/** The reviewed preview target is the real Sound tile's control, not another mounted
 * screen or a selector supplied by the CLI. Do not scroll, focus, click or wake audio. */
export async function previewMountedSound(page: Document, signal: AbortSignal): Promise<SoundPreviewResult | undefined> {
  if (signal.aborted || page.hidden || !page.hasFocus() || page.querySelectorAll('[data-active-canvas-screen="settings"]').length !== 1) return
  const tile = mountedSettingsTarget(page, 'sound')
  const buttons = tile?.querySelectorAll<HTMLButtonElement>('button[data-sound-preview]')
  if (buttons?.length !== 1 || !tile?.isConnected) return
  const button = buttons[0]!
  if (button.disabled || !button.isConnected || !button.getClientRects().length || button.closest('[inert], [hidden], [aria-hidden="true"], [data-base-ui-inert]')) return
  const viewport = page.defaultView
  const scroller = tile.closest<HTMLElement>('[data-settings-scroller]') ?? tile.closest<HTMLElement>('[data-settings-root]')
  if (!scroller || !viewport) return
  for (let node: HTMLElement | null = button; node; node = node.parentElement) {
    const style = viewport.getComputedStyle(node)
    if (style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) return
  }
  const rect = button.getBoundingClientRect(), bounds = scroller.getBoundingClientRect()
  if (!(rect.right > Math.max(bounds.left, 0) && rect.left < Math.min(bounds.right, viewport.innerWidth) &&
        rect.bottom > Math.max(bounds.top, 0) && rect.top < Math.min(bounds.bottom, viewport.innerHeight))) return
  return previewSound()
}

export function soundPreviewMessage(result: SoundPreviewResult): string {
  switch (result.reason) {
    case 'scheduled': return 'Preview played through the page audio player.'
    case 'disabled': return 'Sound is off.'
    case 'quiet-hours': return 'Quiet hours are active.'
    case 'focus': return 'Return to this window to preview.'
    case 'cooldown': return 'Please wait before playing another preview.'
    case 'audio-activation': return 'Press Preview sound again to start audio.'
    case 'audio-unavailable': return 'Page audio is unavailable.'
  }
}
