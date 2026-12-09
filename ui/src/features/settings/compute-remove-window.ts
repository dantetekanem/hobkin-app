import type { ComputeRemoveAction } from 'hobkin/src/cli/compute-remove-contract.mjs'
import type { PoolDestination } from '#shared/protocol/pool.ts'
import { focusMountedSettings, mountedSettingsTarget } from './section-navigation.ts'

function unique(scope: ParentNode, selector: string, attribute?: string, value?: string): HTMLElement | undefined {
  const nodes = [...scope.querySelectorAll<HTMLElement>(selector)].filter(node => attribute === undefined || node.getAttribute(attribute) === value)
  return nodes.length === 1 ? nodes[0] : undefined
}

/**
 * Opens or cancels the External compute tile's inline removal preview for one exact current pairing.
 * Never clicks Confirm removal; a replacement under the same name (new pairingId) invalidates the preview.
 */
export async function driveMountedComputeRemove(
  action: ComputeRemoveAction,
  page: Document,
  read: () => Promise<PoolDestination[]>,
  allow: () => boolean,
  drawn: (node: HTMLElement) => boolean,
  reachable: (node: HTMLElement) => boolean,
  route: () => void,
  observation: () => { screen: string; visible: boolean; overlay: string | null; overlayStack?: readonly string[]; surface?: string },
  settle: () => Promise<void>,
): Promise<boolean> {
  const ready = () => allow() && page.hasFocus() && !page.hidden
  const clear = () => { const view = observation(); return view.visible && !view.surface && !view.overlay && !view.overlayStack?.length }
  const tile = () => mountedSettingsTarget(page, 'compute')
  const fetchExact = async () => {
    const matches = (await read()).filter(item => item.name === action.name && item.pairingId === action.pairing && item.destination !== null)
    return matches.length === 1 ? matches[0] : undefined
  }
  if (!ready() || !clear()) return false
  if (observation().screen !== 'settings') {
    if (action.op !== 'open') return false
    route()
  }
  const initialTile = tile()
  const entry = await fetchExact()
  if (!entry || !ready() || !clear() || (initialTile && tile() !== initialTile)) return false
  let owner = tile()
  while (!owner && ready() && clear()) { await settle(); owner = tile() }
  if (!owner) return false
  const current = () => ready() && clear() && tile() === owner && owner.isConnected && observation().screen === 'settings'
  if (!current()) return false
  if (action.op === 'open' && !focusMountedSettings(page, 'compute')) return false
  const rowOf = () => {
    const row = unique(owner!, '[data-compute-machine]', 'data-compute-machine', action.name)
    return row && row.getAttribute('data-compute-pairing') === action.pairing && drawn(row) ? row : undefined
  }
  let row = rowOf()
  while (!row && current()) { await settle(); row = rowOf() }
  if (!row || !current()) return false
  const previewOf = (r: HTMLElement) => unique(r, '[data-compute-remove-preview]', 'data-compute-remove-preview', action.name)
  const existing = previewOf(row)
  if (action.op === 'open') {
    if (!existing) {
      const openBtn = unique(row, '[data-compute-remove-open]', 'data-compute-remove-open', action.name)
      if (!openBtn || !drawn(openBtn) || !reachable(openBtn) || openBtn.matches(':disabled, [aria-disabled="true"]')) return false
      openBtn.click()
    }
  } else {
    if (!existing) return false
    const cancelBtn = unique(row, '[data-compute-remove-cancel]', 'data-compute-remove-cancel', action.name)
    if (!cancelBtn || !drawn(cancelBtn) || !reachable(cancelBtn) || cancelBtn.matches(':disabled, [aria-disabled="true"]')) return false
    cancelBtn.click()
  }
  while (current()) {
    const liveRow = rowOf()
    if (!liveRow) return false
    const preview = previewOf(liveRow)
    const confirmBtn = preview ? unique(preview, '[data-compute-remove-confirm]', 'data-compute-remove-confirm', action.name) : undefined
    const settled = action.op === 'open' ? Boolean(preview && drawn(preview) && confirmBtn && drawn(confirmBtn)) : !preview
    if (settled) {
      const fresh = await fetchExact()
      const stillRow = rowOf()
      const stillPreview = stillRow ? previewOf(stillRow) : undefined
      return Boolean(fresh && current() && stillRow && (action.op === 'open' ? Boolean(stillPreview && drawn(stillPreview)) : !stillPreview))
    }
    await settle()
  }
  return false
}
