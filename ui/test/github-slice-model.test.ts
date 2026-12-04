import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { HostMessage } from '#shared/protocol/messages.ts'
import manifest from '../../integrations/github/integration.ts'
import { GITHUB_UNKNOWN, sampleGitHub, type GitHubState } from '../../integrations/github/protocol.ts'
import { applyHostMessage, initialHostState } from '../src/lib/host/state.ts'
import { setWindowParts } from '../src/integration/registry.ts'
import { sliceOf } from '../src/integration/slice.ts'

const message = (extra: object): HostMessage => ({ type: 'state', rev: 1, ...extra }) as HostMessage

const hello: HostMessage = { type: 'hello', protocol: 1, home: '/fake/home', model: 'scripted', models: null, viewState: null, owner: { state: 'live', limits: { images: 4, imageBytes: 1 } }, signIn: { status: 'signed-in' } }

test('a replacement host snapshot and GitHub slice become current together', () => {
  const old = { ...GITHUB_UNKNOWN, connection: 'connected', login: 'old' } as const
  const current = { ...old, login: 'current' }
  const prior = applyHostMessage(initialHostState, message({ reset: true, slices: { github: old } }))
  const greeted = applyHostMessage(prior, hello)
  assert.deepEqual([greeted.snapshotReady, greeted.slices.github], [false, old])
  for (const supportsGitHub of [true, false]) {
    const replacement = applyHostMessage(greeted, message({ reset: true, slices: supportsGitHub ? { github: current } : {} }))
    assert.deepEqual([replacement.snapshotReady, replacement.slices.github], [true, supportsGitHub ? current : undefined])
    assert.throws(() => assert.deepEqual([true, old], [true, supportsGitHub ? current : undefined]))
  }
})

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
