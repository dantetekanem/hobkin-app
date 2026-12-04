import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, type ReactNode } from 'react'
import { mountView, readViews } from './view-draws.ts'

readViews({
  'motion/react': {
    AnimatePresence: ({ children }: { children?: ReactNode }) => children ?? null,
    motion: {
      button: ({ children, onClick }: { children?: ReactNode; onClick?: () => void }) => createElement('button', { onClick }, children),
    },
  },
})
const { NewestMessageControl } = await import('../src/features/agent-activity/NewestMessageControl.tsx')

function buttons(node: { childNodes?: Array<{ nodeName: string; childNodes: unknown[] }>; nodeName: string }): typeof node[] {
  return [ ...(node.nodeName === 'BUTTON' ? [node] : []), ...(node.childNodes ?? []).flatMap((child) => buttons(child as typeof node)) ]
}

test('the newest-message action is absent while following and jumps to latest when shown', async () => {
  const hidden = await mountView(() => createElement(NewestMessageControl, { pinned: true, onJump: () => assert.fail('hidden action clicked'), still: false }))
  assert.equal(buttons(hidden.container).length, 0)
  await hidden.unmount()

  let jumps = 0
  const visible = await mountView(() => createElement(NewestMessageControl, { pinned: false, onJump: () => { jumps += 1 }, still: false }))
  const [button] = buttons(visible.container)
  assert.ok(button, 'un-pinned transcript exposes the action')
  ;(button as unknown as { click: () => void }).click()
  assert.equal(jumps, 1)
  await visible.unmount()
})
