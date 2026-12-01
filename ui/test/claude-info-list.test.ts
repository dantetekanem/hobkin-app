import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { SlashCommand } from '#shared/protocol/slash.ts'
import { agentCommands } from '../src/features/work/agent-slash.ts'

test('Claude information labels retain their metadata without displacing window labels', () => {
  const usage: SlashCommand = { name: '/usage', description: 'Show usage', source: 'claude', count: 3 }
  const context: SlashCommand = { name: '/context', description: 'Show context', source: 'claude', count: 1 }
  const offered: SlashCommand[] = [
    { name: '/model', description: 'Another model label', source: 'claude', count: 10 },
    usage,
    { name: '/effort', description: 'Another effort label', source: 'claude', count: 10 },
    context,
  ]
  const displayed = agentCommands(offered)
  assert.deepEqual(displayed.slice(0, 2).map(({ name, source }) => ({ name, source })), [
    { name: '/model', source: 'hobkin' }, { name: '/effort', source: 'hobkin' },
  ])
  assert.deepEqual(displayed.slice(2), [usage, context])
  const own = displayed.slice(0, 2)
  assert.deepEqual(agentCommands([]), own)
  assert.deepEqual(agentCommands([usage]), [...own, usage])
  assert.deepEqual(agentCommands([context, usage]), [...own, context, usage])
  assert.notDeepEqual(displayed, [...own, ...offered])
})
