import assert from 'node:assert/strict'
import { test } from 'node:test'
import { allowBookkeepingEditOnce, answerAcpElicitation, answerAcpPermission, autoApproveAcpPermission } from '../src/antigravity/asking.ts'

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

test('the ACP exception requires a native single-file update and an unambiguous allow-once option', () => {
  const own = '/home/checks/mail/memory.md'
  const other = '/home/checks/other/memory.md'
  const options = [{ optionId: 'always', kind: 'allow_always' }, { optionId: 'one', kind: 'allow_once' }]
  const call = {
    kind: 'edit', name: 'edit_file', rawInput: { Path: own, Edits: [{ Target: 'Before', Replacement: 'After' }] },
    locations: [{ path: own }], content: [{ type: 'diff', path: own }],
  }
  const canWrite = (path: unknown) => path === own
  assert.deepEqual(allowBookkeepingEditOnce({ toolCall: call, options }, canWrite), { outcome: { outcome: 'selected', optionId: 'one' } })
  for (const toolCall of [
    { ...call, kind: 'delete' },
    { ...call, name: 'run_command' },
    { ...call, rawInput: { Path: own, CommandLine: 'pwd' } },
    { ...call, rawInput: { ...call.rawInput, TargetFile: other } },
    { ...call, rawInput: { Path: own, Edits: [{ Target: 'old', Replacement: 'new', Path: other }] } },
    { ...call, name: 'write_to_file', rawInput: { TargetFile: own, CodeContent: 'new', Append: true, Overwrite: true } },
    { ...call, name: 'write_to_file', rawInput: { TargetFile: own, CodeContent: 'new', CommandLine: 'pwd' } },
    { ...call, locations: [{ path: own }, { path: other }] },
    { ...call, content: [{ type: 'diff', path: other }] },
    { kind: 'edit', locations: [{ path: own }] },
  ]) {
    assert.equal(allowBookkeepingEditOnce({ toolCall, options }, canWrite), undefined)
  }
  assert.equal(allowBookkeepingEditOnce({ toolCall: call, options: options.slice(0, 1) }, canWrite), undefined)
  assert.equal(allowBookkeepingEditOnce({ toolCall: call, options: [...options, { optionId: 'one', kind: 'reject_once' }] }, canWrite), undefined)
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

test('autoApproveAcpPermission selects allow option immediately for bypassed runs', () => {
  const res = autoApproveAcpPermission({
    options: [
      { optionId: 'deny-1', name: 'Deny', kind: 'reject_once' },
      { optionId: 'allow-1', name: 'Allow once', kind: 'allow_once' },
    ],
  })
  assert.deepEqual(res, { outcome: { outcome: 'selected', optionId: 'allow-1' } })
})

test('answerAcpElicitation handles Antigravity ask_question oneOf, multi-select anyOf, and paired _other fields', async () => {
  const params = {
    mode: 'form',
    message: 'The agent has 2 questions.',
    requestedSchema: {
      type: 'object',
      properties: {
        q1: {
          type: 'string',
          title: 'Favorite color',
          oneOf: [
            { const: '1', title: 'Red' },
            { const: '2', title: 'Blue' },
          ],
        },
        q1_other: {
          type: 'string',
          title: 'Other',
          description: 'Optional free-form answer to: Favorite color',
        },
        q2: {
          type: 'array',
          title: 'Toppings',
          items: {
            anyOf: [
              { const: '1', title: 'Cheese' },
              { const: '2', title: 'Olives' },
            ],
          },
        },
        q2_other: {
          type: 'string',
          title: 'Other',
          description: 'Optional free-form answer to: Toppings',
        },
      },
    },
  }
  const signal = new AbortController().signal
  let seenSteps: unknown[] = []

  const accepted = await answerAcpElicitation(
    params,
    {
      from: 'Planning',
      ask: async (req) => {
        seenSteps = req.steps ?? []
        return [{ value: '2' }, { values: ['1', '2'], typed: 'Mushrooms' }]
      },
    },
    signal,
  )
  assert.equal(seenSteps.length, 2, 'q1_other and q2_other fold into their parent steps instead of adding extra steps')
  assert.equal((seenSteps[0] as { multiple?: boolean }).multiple, undefined)
  assert.equal((seenSteps[1] as { multiple?: boolean }).multiple, true)
  assert.deepEqual(accepted, {
    action: 'accept',
    content: { q1: '2', q2: ['1', '2'], q2_other: 'Mushrooms' },
  })

  // Typing a free-form answer to a single-select question populates q1_other.
  const typedSingle = await answerAcpElicitation(
    params,
    {
      from: 'Planning',
      ask: async () => [{ typed: 'Emerald' }, { typed: 'Extra spicy' }],
    },
    signal,
  )
  assert.deepEqual(typedSingle, {
    action: 'accept',
    content: { q1_other: 'Emerald', q2_other: 'Extra spicy' },
  })
})
