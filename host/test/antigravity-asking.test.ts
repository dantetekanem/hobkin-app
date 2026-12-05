import assert from 'node:assert/strict'
import { test } from 'node:test'
import { answerAcpElicitation, answerAcpPermission } from '../src/antigravity/asking.ts'

test('answerAcpPermission maps Hobkin question answers to ACP outcomes', async () => {
  const baseParams = {
    toolCall: {
      toolCallId: 'tc-1',
      title: 'run_command',
      rawInput: { CommandLine: 'rm -rf dist' },
    },
    options: [
      { optionId: 'allow-1', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'always-1', name: 'Always allow', kind: 'allow_always' },
      { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' },
    ],
  }
  const signal = new AbortController().signal

  const allowed = await answerAcpPermission(baseParams, { from: 'Fix build', ask: async () => 'allow-1' }, signal)
  assert.deepEqual(allowed, { outcome: { outcome: 'selected', optionId: 'allow-1' } })

  const always = await answerAcpPermission(baseParams, { from: 'Fix build', ask: async () => 'always-1' }, signal)
  assert.deepEqual(always, { outcome: { outcome: 'selected', optionId: 'always-1' } })

  const denied = await answerAcpPermission(baseParams, { from: 'Fix build', ask: async () => 'deny-1' }, signal)
  assert.deepEqual(denied, { outcome: { outcome: 'selected', optionId: 'deny-1' } })

  // Putting off the question (`null`) resolves cleanly to reject when a reject option exists.
  const putOff = await answerAcpPermission(baseParams, { from: 'Fix build', ask: async () => null }, signal)
  assert.deepEqual(putOff, { outcome: { outcome: 'selected', optionId: 'deny-1' } })

  // Aborted turn cancels immediately without asking.
  const abort = new AbortController()
  abort.abort()
  let asked = false
  const aborted = await answerAcpPermission(
    baseParams,
    {
      from: 'Fix build',
      ask: async () => {
        asked = true
        return 'allow-1'
      },
    },
    abort.signal,
  )
  assert.equal(asked, false)
  assert.deepEqual(aborted, { outcome: { outcome: 'cancelled' } })
})

test('answerAcpElicitation maps Question Sheet step replies to accept and cancel', async () => {
  const params = {
    message: 'Choose target release settings',
    requestedSchema: {
      type: 'object',
      properties: {
        branch: { type: 'string', description: 'Branch name' },
        dryRun: { type: 'boolean', title: 'Dry run?' },
      },
    },
  }
  const signal = new AbortController().signal

  const accepted = await answerAcpElicitation(
    params,
    {
      from: 'Deploy',
      ask: async () => [{ typed: 'release/1.2' }, { value: '1' }],
    },
    signal,
  )
  assert.deepEqual(accepted, { action: 'accept', content: { branch: 'release/1.2', dryRun: true } })

  const cancelled = await answerAcpElicitation(params, { from: 'Deploy', ask: async () => null }, signal)
  assert.deepEqual(cancelled, { action: 'cancel' })
})
