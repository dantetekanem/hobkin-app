import { isMountedLaunchHint, type LaunchHintKey, type MountedLaunchHint } from 'hobkin/src/cli/launch-defaults-projection.mjs'
import type { LiveSettingsReceipt } from '#shared/protocol/ui-drive-settings.ts'

// A passive read never opens the form. Its redacted attributes come from the exact
// rendered form, not from the saved preferences, stores, or a worker/provider probe.
export async function mountedLaunchHints(page: Document, key: LaunchHintKey, epoch: number,
  usable: (node: HTMLElement, form: MountedLaunchHint['form']) => boolean, current: () => boolean): Promise<LiveSettingsReceipt> {
  const inspect = () => {
    const candidates = [...page.querySelectorAll<HTMLElement>('[data-launch-hints]')].filter(node =>
      node.getAttribute('data-launch-hints-epoch') === String(epoch) && node.isConnected)
    const rows = candidates.flatMap(node => {
      const bytes = node.getAttribute('data-launch-hints')
      if (!bytes || bytes.length > 512) return []
      let value: unknown
      try { value = JSON.parse(bytes) } catch { return [] }
      return isMountedLaunchHint(key, value) && usable(node, value.form) ? [{node, bytes, value}] : []
    })
    return rows.length === 1 ? rows[0] : undefined
  }
  if (!current()) return {status:'unavailable'}
  const first = inspect()
  if (!first) return {status:'unavailable'}
  // The call is asynchronous at the window boundary. A replacement with identical
  // attributes is still a different native form and cannot attest this request.
  await Promise.resolve()
  const next = inspect()
  if (!current() || !next || next.node !== first.node || next.bytes !== first.bytes) return {status:'stale'}
  return {status:'applied',value:first.value}
}
