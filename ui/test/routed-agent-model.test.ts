import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { CLAUDE_CODE_DEFAULTS } from '#shared/protocol/claude-code.ts'
import { agentHarness } from '../../host/src/claude-code/agents.ts'
import { temporaryDirectory } from '../../host/test/support.ts'
import { ClaudeRuns } from '../../host/src/claude-code/runs.ts'
import { AgentModelLine, AgentModelPill } from '../src/app/AgentModelChoice.tsx'
import { agentsFrom } from '../src/lib/host/frame.ts'
import { hostStore } from '../src/lib/host/client.ts'

const job = {
  id: 'session:compute', harnessId: 'ab07527d-6a46-4fc8-9a30-7d3285498fc5',
  kind: 'background', state: 'running', title: 'Finish and verify the compute pool',
  tier: 'max', model: 'openai-codex/gpt-6.2-astra', effort: 'max',
} as const

test('the header and dock show the model reported by this launch, not the requested Max binding', async (t) => {
  const published: string[] = []
  const runs = new ClaudeRuns({ onChange: () => published.push(labels().header) })
  const snapshot = { runs: [job] }
  const initial = hostStore.getInitialState()
  t.mock.method(hostStore, 'getInitialState', () => ({ ...initial, home: '/test', snapshot: runs.mark(snapshot) }))
  function labels() {
    const agent = agentsFrom(runs.mark(snapshot))[0]!
    return {
      header: renderToStaticMarkup(createElement(AgentModelLine, { agent })),
      dock: renderToStaticMarkup(createElement(AgentModelPill, { agent })),
    }
  }
  // Use the host's real route and harness, but replace the provider process with a fixed stream.
  const cwd = temporaryDirectory(t)
  const claude = join(cwd, 'claude')
  const session_id = job.harnessId
  const records = [
    { type: 'system', subtype: 'init', session_id, model: 'claude-opus-5-5' },
    { type: 'assistant', session_id, effort: 'max', message: { role: 'assistant', model: 'claude-opus-5-5', content: [] } },
    { type: 'result', subtype: 'success', session_id },
  ]
  writeFileSync(claude, `#!/bin/sh\nread -r prompt\ncat <<'RECORDS'\n${records.map(row => JSON.stringify(row)).join('\n')}\nRECORDS\n`, { mode: 0o700 })
  const run = await agentHarness({
    runs,
    settings: () => ({ ...CLAUDE_CODE_DEFAULTS, enabled: true, kinds: { sessions: true, routines: false, work: false } }),
    findClaude: () => claude,
    ask: async () => null,
  }, async () => ({ scheduleId: 'session.compute' }))
  await run({ ...job, id: session_id, harness: 'pi', cwd, prompt: 'Test', sessionFile: join(cwd, 'job.jsonl') })
  assert.deepEqual(published, ['Max tier - Model not reported', 'Max tier - claude-opus-5-5', 'Max tier - claude-opus-5-5/max'])
  assert.equal(labels().header, 'Max tier - claude-opus-5-5/max')
  assert.match(labels().dock, /Max tier: claude-code\/claude-opus-5-5 at max/)

  const previous = runs.routed(job.harnessId)
  runs.routed(job.harnessId)
  previous('claude-sonnet-5-5', 'medium') // late evidence from the previous launch
  assert.equal(labels().header, 'Max tier - Model not reported')
  assert.match(labels().dock, /title="Max tier: The model is not reported\./)

  runs.onPi(job.harnessId)
  assert.match(labels().header, /gpt-6\.2-astra\/max$/)
  assert.match(labels().dock, /openai-codex\/gpt-6\.2-astra at max/)
})
