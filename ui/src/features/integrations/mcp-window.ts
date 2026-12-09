import { isMcpWindowAction, type McpWindowAction, type McpWindowReceipt } from 'hobkin/src/cli/mcp-window-contract.mjs'
import type { UiDriveObservation } from '@/app/ui-drive.ts'

type Drawn = (node: Element | null | undefined) => node is HTMLElement

/** Open/close an exact live Pi MCP server detail or arm/cancel its two-step removal without ever confirming removal. */
export async function driveMountedMcpServer(
  action: McpWindowAction,
  page: Document,
  current: () => boolean,
  drawn: Drawn,
  reachable: (node: HTMLElement) => boolean,
  openIntegrations: () => void,
  observe: () => UiDriveObservation,
  wait: () => Promise<void>,
): Promise<McpWindowReceipt | false> {
  if (!isMcpWindowAction(action) || !current()) return false

  const findDetail = () => {
    const nodes = [...page.querySelectorAll<HTMLElement>('[data-mcp-detail]')].filter(
      node => node.dataset.mcpDetail === action.server && node.dataset.mcpDetailLive === 'true' && drawn(node),
    )
    return nodes.length === 1 ? nodes[0]! : null
  }
  const findTile = () => {
    const nodes = [...page.querySelectorAll<HTMLElement>('button[data-mcp-server]')].filter(
      node => node.dataset.mcpServer === action.server && node.dataset.mcpLive === 'true' && drawn(node) && reachable(node),
    )
    return nodes.length === 1 ? nodes[0]! : null
  }

  const deadline = Date.now() + 2500
  const before = observe()
  if (!before.visible || before.surface || before.screen === 'connect' || before.screen === 'unavailable') return false

  if (action.op === 'open') {
    if (before.overlay && before.overlay !== 'detail') return false
    if (before.screen !== 'integrations') openIntegrations()
    let clicked = false
    while (Date.now() < deadline) {
      if (!current()) return false
      const now = observe()
      if (now.screen === 'integrations' && now.visible && !now.surface) {
        const detail = findDetail()
        if (detail && now.overlay === 'detail' && now.overlayStack?.length === 1 && now.overlayStack[0] === 'detail') {
          return { server: action.server, status: 'open' }
        }
        if (!clicked && !now.overlay && !now.overlayStack?.length) {
          const tile = findTile()
          if (tile) { tile.click(); clicked = true }
        }
      }
      await wait()
    }
    return false
  }

  // Close, remove-arm, and remove-cancel require the exact live server detail panel to already be open.
  if (before.screen !== 'integrations' || before.overlay !== 'detail' || before.overlayStack?.length !== 1) return false
  const detail = findDetail()
  if (!detail) return false

  if (action.op === 'close') {
    const closeBtn = detail.querySelector<HTMLElement>('button[data-mcp-close]')
    if (!drawn(closeBtn) || !reachable(closeBtn)) return false
    closeBtn.click()
    while (Date.now() < deadline) {
      if (!current()) return false
      const now = observe()
      if (now.screen === 'integrations' && now.visible && !now.surface && !now.overlay && !now.overlayStack?.length && !findDetail()) {
        return { server: action.server, status: 'closed' }
      }
      await wait()
    }
    return false
  }

  const removeBtn = detail.querySelector<HTMLElement>('button[data-mcp-remove]')
  if (!drawn(removeBtn) || !reachable(removeBtn)) return false

  if (action.op === 'remove-arm') {
    // Only press when unarmed; never press an armed button (which would delete the server).
    if (removeBtn.dataset.mcpRemoveArmed === 'true') return { server: action.server, status: 'remove-armed' }
    if (removeBtn.dataset.mcpRemoveArmed !== 'false') return false
    removeBtn.click()
    while (Date.now() < deadline) {
      if (!current()) return false
      const now = observe()
      const currentDetail = findDetail()
      const btn = currentDetail?.querySelector<HTMLElement>('button[data-mcp-remove]')
      if (now.screen === 'integrations' && now.visible && now.overlay === 'detail' && now.overlayStack?.length === 1 && btn?.dataset.mcpRemoveArmed === 'true') {
        return { server: action.server, status: 'remove-armed' }
      }
      await wait()
    }
    return false
  }

  // remove-cancel: disarm by blurring / moving focus to Close without clicking Remove.
  if (removeBtn.dataset.mcpRemoveArmed !== 'true') return false
  const closeBtn = detail.querySelector<HTMLElement>('button[data-mcp-close]')
  removeBtn.blur?.()
  if (drawn(closeBtn) && reachable(closeBtn)) closeBtn.focus({ preventScroll: true })
  while (Date.now() < deadline) {
    if (!current()) return false
    const now = observe()
    const currentDetail = findDetail()
    const btn = currentDetail?.querySelector<HTMLElement>('button[data-mcp-remove]')
    if (now.screen === 'integrations' && now.visible && now.overlay === 'detail' && now.overlayStack?.length === 1 && btn?.dataset.mcpRemoveArmed === 'false') {
      return { server: action.server, status: 'remove-cancelled' }
    }
    await wait()
  }
  return false
}
