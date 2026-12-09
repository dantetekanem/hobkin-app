import assert from 'node:assert/strict'
import { test } from 'node:test'
import { driveMountedMcpServer } from '../src/features/integrations/mcp-window.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'

test('driveMountedMcpServer opens live detail, arms/cancels two-step removal without deleting, refuses sample data, and closes cleanly', async () => {
  let screen = 'home'
  let openDetail: string | null = null
  let live = true
  let armed = false
  let removed = 0
  let focused: unknown = null

  const closeBtn = {
    isConnected: true,
    focus() { focused = closeBtn },
    click() { openDetail = null; armed = false },
  }
  const removeBtn = {
    isConnected: true,
    get dataset() { return { mcpRemoveArmed: armed ? 'true' : 'false' } },
    click() {
      if (armed) removed++
      else armed = true
    },
    blur() { armed = false },
  }
  const detailNode = {
    isConnected: true,
    get dataset() { return { mcpDetail: openDetail ?? '', mcpDetailLive: live ? 'true' : 'false' } },
    querySelector: (s: string) => s === 'button[data-mcp-close]' ? closeBtn : s === 'button[data-mcp-remove]' ? removeBtn : null,
  }
  const docsTile = {
    isConnected: true,
    get dataset() { return { mcpServer: 'docs', mcpLive: live ? 'true' : 'false' } },
    click() { openDetail = 'docs' },
  }

  const page = {
    querySelectorAll: (s: string) => {
      if (s === '[data-mcp-detail]') return openDetail ? [detailNode] : []
      if (s === 'button[data-mcp-server]') return screen === 'integrations' ? [docsTile] : []
      return []
    },
  } as unknown as Document

  const observe = (): UiDriveObservation => ({
    screen,
    routeKey: screen,
    owner: {},
    visible: true,
    focus: null,
    overlay: openDetail ? 'detail' : null,
    overlayStack: openDetail ? ['detail'] : [],
    selection: null,
    controls: [],
  })
  const drawn = (node: Element | null | undefined): node is HTMLElement => Boolean(node && (node as unknown as { isConnected: boolean }).isConnected)
  const wait = () => new Promise<void>(r => setTimeout(r, 1))
  const openIntegrations = () => { screen = 'integrations' }

  // Sample data (live=false) is refused
  live = false
  assert.equal(await driveMountedMcpServer({ kind: 'mcp-window', op: 'open', server: 'docs' }, page, () => true, drawn, () => true, openIntegrations, observe, wait), false)
  assert.equal(openDetail, null)

  // Live server detail opens cleanly
  live = true
  assert.deepEqual(await driveMountedMcpServer({ kind: 'mcp-window', op: 'open', server: 'docs' }, page, () => true, drawn, () => true, openIntegrations, observe, wait), { server: 'docs', status: 'open' })
  assert.equal(openDetail, 'docs')

  // Arming two-step removal never deletes, even if called twice
  assert.deepEqual(await driveMountedMcpServer({ kind: 'mcp-window', op: 'remove-arm', server: 'docs' }, page, () => true, drawn, () => true, openIntegrations, observe, wait), { server: 'docs', status: 'remove-armed' })
  assert.equal(armed, true)
  assert.deepEqual(await driveMountedMcpServer({ kind: 'mcp-window', op: 'remove-arm', server: 'docs' }, page, () => true, drawn, () => true, openIntegrations, observe, wait), { server: 'docs', status: 'remove-armed' })
  assert.equal(removed, 0)

  // Cancelling disarms without deleting
  assert.deepEqual(await driveMountedMcpServer({ kind: 'mcp-window', op: 'remove-cancel', server: 'docs' }, page, () => true, drawn, () => true, openIntegrations, observe, wait), { server: 'docs', status: 'remove-cancelled' })
  assert.equal(armed, false)
  assert.equal(removed, 0)
  assert.equal(focused, closeBtn)

  // Close dismisses detail panel cleanly
  assert.deepEqual(await driveMountedMcpServer({ kind: 'mcp-window', op: 'close', server: 'docs' }, page, () => true, drawn, () => true, openIntegrations, observe, wait), { server: 'docs', status: 'closed' })
  assert.equal(openDetail, null)
  assert.equal(removed, 0)
})
