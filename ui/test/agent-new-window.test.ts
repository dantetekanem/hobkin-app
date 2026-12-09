import assert from 'node:assert/strict'
import { test } from 'node:test'
import { driveMountedAgentNew } from '../src/features/hobkins/agent-new-window.ts'
import { useNewHobkin } from '../src/features/hobkins/store.ts'
import type { UiDriveObservation } from '../src/app/ui-drive.ts'

test('driveMountedAgentNew opens and cancels the native NewHobkin form without clicking Start', async t => {
  const prev = useNewHobkin.getState()
  t.after(() => useNewHobkin.setState(prev, true))
  useNewHobkin.setState({ open: false, prepared: null })

  let active: unknown = null
  let starts = 0
  let extraDialog = false

  const input = {
    isConnected: true,
    focus() { active = input },
    matches: (s: string) => s.includes('input'),
  }
  const startButton = {
    isConnected: true,
    click() { starts++ },
  }
  const dialog = {
    isConnected: true,
    contains: (n: unknown) => n === dialog || n === form || n === input || n === startButton,
    matches: (s: string) => s.includes('dialog'),
  }
  const otherDialog = {
    isConnected: true,
    contains: (n: unknown) => n === otherDialog,
    matches: (s: string) => s.includes('dialog'),
  }
  const form = {
    isConnected: true,
    closest: (s: string) => s.includes('dialog') ? dialog : null,
    querySelector: (s: string) => s.includes('input') ? input : null,
    focus() { active = form },
  }

  const page = {
    querySelectorAll: (s: string) => {
      if (s === 'form[data-launch-hints]') return useNewHobkin.getState().open ? [form] : []
      if (s.includes('[role="dialog"]')) return [...(useNewHobkin.getState().open ? [dialog] : []), ...(extraDialog ? [otherDialog] : [])]
      return []
    },
  } as unknown as Document

  const observe = (): UiDriveObservation => {
    const open = useNewHobkin.getState().open
    const stack = [...(open ? ['dialog' as const] : []), ...(extraDialog ? ['dialog' as const] : [])]
    return {
      screen: 'home',
      routeKey: 'home',
      owner: {},
      visible: true,
      focus: null,
      overlay: stack.length ? 'dialog' : null,
      overlayStack: stack,
      selection: null,
      controls: [],
    }
  }
  const drawn = (node: Element | null | undefined): node is HTMLElement => Boolean(node && (node as unknown as { isConnected: boolean }).isConnected)
  const wait = () => new Promise<void>(r => setTimeout(r, 1))

  // Cancel refuses when closed
  assert.equal(await driveMountedAgentNew({ kind: 'agent-new-window', op: 'cancel' }, page, () => true, drawn, () => true, observe, wait), false)

  // Open focuses form input without starting
  assert.deepEqual(await driveMountedAgentNew({ kind: 'agent-new-window', op: 'open' }, page, () => true, drawn, () => true, observe, wait), { status: 'open' })
  assert.equal(useNewHobkin.getState().open, true)
  assert.equal(active, input)
  assert.equal(starts, 0)

  // Re-opening while open refuses; cancel while covered by second dialog refuses
  assert.equal(await driveMountedAgentNew({ kind: 'agent-new-window', op: 'open' }, page, () => true, drawn, () => true, observe, wait), false)
  extraDialog = true
  assert.equal(await driveMountedAgentNew({ kind: 'agent-new-window', op: 'cancel' }, page, () => true, drawn, () => true, observe, wait), false)
  extraDialog = false

  // Clean cancel closes the form
  assert.deepEqual(await driveMountedAgentNew({ kind: 'agent-new-window', op: 'cancel' }, page, () => true, drawn, () => true, observe, wait), { status: 'cancelled' })
  assert.equal(useNewHobkin.getState().open, false)
  assert.equal(starts, 0)
})
