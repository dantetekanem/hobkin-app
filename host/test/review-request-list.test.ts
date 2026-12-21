import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import { learnCodeHosts } from '#shared/review/ids.ts'
import { SKILLS_UNKNOWN } from '#shared/pi-resources/wire.ts'
import { catalogReader } from '../src/catalog-read.ts'
import { Reviews } from '../src/review/reviews.ts'
import { reviewHandlers, toPrepare } from '../src/review/seat.ts'
import { reviewStore } from '../src/review/store.ts'
import { defineIntegration } from '#shared/integration/manifest.ts'
import type { ReviewList } from '#shared/review/status.ts'
import { afterTest, Client, hostFor, temporaryDirectory } from './support.ts'

const pull = (url: string): PullRequest => ({
  repo: 'Acme/Shop', number: 4, url, title: 'New label', head: 'a'.repeat(40), author: 'other',
  updatedAt: '2026-11-20T00:00:00Z', labels: [], draft: false, review: 'none', checks: 'none',
})

test('review.list and the read-only catalog include real integration requests even without Work or automatic preparation', async t => {
  learnCodeHosts([{ name: 'forge', web: 'https://code.example.invalid' }])
  t.after(() => learnCodeHosts([]))
  const home = temporaryDirectory(t)
  const reviews = new Reviews({
    store: reviewStore(home),
    sources: {
      change: { head: async () => assert.fail('no change read'), read: async () => assert.fail('no build') },
      pull: { head: async () => assert.fail('no pull read'), read: async () => assert.fail('no build') },
    },
    work: () => ({ workAction: async () => assert.fail('no Work actions') }), card: () => null,
  })
  t.after(() => reviews.close())
  const github = pull('https://github.com/Acme/Shop/pull/4')
  const forge = pull('https://code.example.invalid/Acme/Shop/pull/4')
  const known = { mine: [pull('https://github.com/Mine/Repo/pull/4')], waiting: [github, forge, github], sample: false }
  assert.deepEqual(toPrepare(null, known), [], 'display never opts into background work')
  const list = reviewHandlers(reviews, 'window', () => known)['review.list']!
  assert.deepEqual((await list({})).requested, [github, forge])
  const read = catalogReader({
    capture: () => ({ home, dataRoot: home, epoch: 'one' }), reviews, work: () => null, pulls: () => known,
    skills: { state: SKILLS_UNKNOWN, read: async () => assert.fail(), refresh: async () => assert.fail() },
  })
  const result = await read({ kind: 'review-journey', op: 'list' }, home, encodeURIComponent(home))
  assert.ok(result.ok && 'reviewJourney' in result.view)
  assert.deepEqual(result.view.reviewJourney.rows.map(row => [row.id, row.standing, row.state]), [
    ['pr:acme/shop/4', 'requested', 'idle'], ['pr:forge:acme/shop/4', 'requested', 'idle'],
  ])
  known.sample = true
  assert.equal((await list({})).requested, undefined)
  assert.deepEqual(reviews.list().reviews, [], 'no fake build status persisted')
})

test('host command includes requests from a running custom integration with no window screen', async t => {
  const request = pull('https://github.com/acme/shop/pull/4')
  const known = { mine: [], waiting: [request], sample: false }
  const host = await hostFor(t, { integrationFolder: [{
    folder: 'incoming',
    manifest: defineIntegration({ id: 'incoming', name: 'Incoming', line: 'Test', screens: [], commands: {} }),
    host: () => ({ pulls: () => known }),
  }] })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  const list = await client.run<ReviewList>('review.list')
  assert.deepEqual(list.requested, [request])
  assert.deepEqual(list.reviews, [])
  known.waiting = []
  assert.equal((await client.run<ReviewList>('review.list')).requested, undefined)
  await client.run('view.open', { screen: 'reviews' })
})
