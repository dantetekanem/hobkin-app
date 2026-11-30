import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HostMessage } from '#shared/protocol/messages.ts'
import manifest from '../../integrations/github/integration.ts'
import { GITHUB_UNKNOWN, sampleGitHub, type GitHubState } from '../../integrations/github/protocol.ts'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'
import { setWindowParts } from '../src/integration/registry.ts'
import { sliceOf } from '../src/integration/slice.ts'

const message = (extra: object): HostMessage => ({ type: 'state', rev: 1, ...extra }) as HostMessage

test('GitHub slice follows the integration keep, replace, and reset model', () => {
  setWindowParts([{ manifest, unknown: GITHUB_UNKNOWN, sample: sampleGitHub }])
  try {
    const first = { ...GITHUB_UNKNOWN, connection: 'connected', login: 'first' } as const
    const second = { ...first, login: 'second' }
    const supplied = applyHostMessage(initialHostState, message({ reset: true, slices: { github: first } }))
    const kept = applyHostMessage(supplied, message({ slices: { other: 1 } }))
    const replaced = applyHostMessage(kept, message({ slices: { github: second } }))
    const reset = applyHostMessage(replaced, message({ reset: true, slices: { other: 2 } }))
    const trace = [supplied, kept, replaced, reset].map(state => sliceOf<GitHubState>('github', state, true))
    const allowed = [first, first, second, GITHUB_UNKNOWN]
    assert.deepEqual(trace, allowed)
    assert.throws(() => assert.deepEqual([first, first, second, second], allowed), 'a stale slice after reset is incompatible')
    assert.equal(sliceOf<GitHubState>('github', reset, false).sample, true)
  } finally {
    setWindowParts([])
  }
})
