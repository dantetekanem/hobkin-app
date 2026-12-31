import assert from 'node:assert/strict'
import { test } from 'node:test'
import { authoredByGitHubViewer, resolveGitHubPullOwner } from '#shared/review/status.ts'
import { requestedBy, whosePull } from '../src/review/owner.ts'

const ME = { viewer: 'Dev', emails: ['dev@example.invalid'], agents: ['helper-bot[bot]'] }

test('requestedBy rejects leading-dash flag-like email addresses', () => {
  assert.deepEqual(requestedBy('Requested by --help@example.invalid and -x@example.invalid'), [])
  assert.deepEqual(requestedBy('Requested by --flag@example.invalid and dev@example.invalid'), ['dev@example.invalid'])
})

test('a pull request is the user’s when they wrote it, by their login or one of their addresses', () => {
  const pull = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 482 }
  const own = whosePull({ author: 'dev', description: '' }, ME)
  assert.deepEqual(own, { author: 'dev', mine: true, viewer: 'Dev' }, 'logins do not care about case')
  assert.equal(authoredByGitHubViewer(pull, own), true)
  assert.equal(authoredByGitHubViewer({ ...pull, host: 'corp' }, own), false, 'only GitHub pull requests match the signed-in GitHub viewer')

  const byEmail = whosePull({ author: 'Dev@Example.invalid', description: '' }, ME)
  assert.deepEqual(byEmail, { author: 'Dev@Example.invalid', mine: true, viewer: 'Dev' })
  assert.equal(authoredByGitHubViewer(pull, byEmail), false, 'an address match is not the GitHub viewer login')

  const other = whosePull({ author: 'someone', description: 'Requested by dev@example.invalid' }, ME)
  assert.deepEqual(other, { author: 'someone', mine: false, viewer: 'Dev' }, 'only an agent opens one for somebody')
  assert.equal(authoredByGitHubViewer(pull, other), false)
})

test('a pull request an agent opened is the user’s when the first "requested by" line names one of their addresses, never one after "modified by"', () => {
  const pull = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 482 }
  const agent = (description: string) => whosePull({ author: 'Helper-Bot[bot]', description }, ME)
  const delegated = agent('Adds the retry.\n\nRequested by: Dev <dev@example.invalid>\nRequested by: other@example.invalid')
  assert.equal(delegated.mine, true)
  assert.equal(authoredByGitHubViewer(pull, delegated), false, 'an agent-authored PR is still approved by the signed-in user')
  assert.equal(agent('Requested by other@example.invalid, modified by dev@example.invalid').mine, false)
  assert.equal(agent('Requested by other@example.invalid\nRequested by dev@example.invalid').mine, false, 'only the first such line counts')
  assert.equal(agent('Adds the retry.').mine, false)
})

test('a pull request nobody can place is someone else’s, and unknown viewer evidence never claims self-authorship', () => {
  const pull = { kind: 'pull' as const, owner: 'acme', repo: 'shop', number: 482 }
  assert.deepEqual(whosePull({ author: null, description: 'Requested by dev@example.invalid' }, ME), { author: null, mine: false, viewer: 'Dev' })
  assert.deepEqual(whosePull({ author: 'dev', description: '' }, { viewer: null }), { author: 'dev', mine: false })
  assert.equal(authoredByGitHubViewer(pull, { author: 'dev', mine: true }), false)
  assert.equal(authoredByGitHubViewer(pull, { author: 'dev', mine: true, viewer: null }), false)
  assert.equal(authoredByGitHubViewer(pull, { author: null, mine: true, viewer: 'dev' }), false)
  assert.equal(authoredByGitHubViewer(pull, undefined), false)

  // Saved reviews from before viewer was recorded pick up live viewer evidence, and drop self-ownership on account switch.
  const legacy = { author: 'Dev', mine: true }
  assert.deepEqual(resolveGitHubPullOwner(legacy, 'dev'), { author: 'Dev', mine: true, viewer: 'dev' })
  assert.deepEqual(resolveGitHubPullOwner(legacy, null), { author: 'Dev', mine: true, viewer: null })
  assert.deepEqual(resolveGitHubPullOwner({ author: 'alice', mine: true, viewer: 'alice' }, 'bob'), { author: 'alice', mine: false, viewer: 'bob' })
  assert.deepEqual(resolveGitHubPullOwner({ author: 'helper-bot[bot]', mine: true, viewer: 'alice' }, 'alice'), { author: 'helper-bot[bot]', mine: true, viewer: 'alice' })
})
