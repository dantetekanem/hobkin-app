import assert from 'node:assert/strict'
import { test } from 'node:test'
import { blockOpen, useBlocks, type Choice } from '../src/features/agent-activity/blocks.ts'

test('block visibility follows the model across settings, clicks, toggles and arrivals', () => {
  useBlocks.setState(useBlocks.getInitialState())
  let choice: Choice | null = null
  let since = 0
  let byDefault = false
  const visible = () => blockOpen(choice, useBlocks.getState(), { since, byDefault })
  const check = (expected: boolean) => assert.equal(visible(), expected)
  check(false)
  byDefault = true // Settings
  check(true)
  choice = { open: !visible(), turn: useBlocks.getState().turn } // Click
  check(false)
  useBlocks.getState().toggleAll() // Toggle
  check(true)
  assert.throws(() => check(false), assert.AssertionError) // incompatible stale manual choice
  useBlocks.getState().toggleAll()
  check(false)
  since = useBlocks.getState().turn // Arrive
  choice = null
  check(true)
})
