import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AssessmentSummary } from '#shared/review/assessment.ts'
import { chatTeller, mergedReviewTeller, readyReviewIds, readyLine, type ReadyReview } from '../src/review/notify.ts'
import { temporaryDirectory } from './support.ts'

const summary: AssessmentSummary = { level: 'high', critical: true, needsYou: 2, worthALook: 1, safe: 3, storyBy: 'model', at: '2026-11-12T15:00:05.000Z' }
const change: ReadyReview = { id: 'change:shop:4c9e21', kind: 'change', title: 'Round the total', project: 'shop', head: '4c9e21aa4c9e21aa4c9e21aa', at: summary.at, summary }
const pull: ReadyReview = { id: 'pr:acme/web/12', kind: 'pull', title: 'Tighten the login form', project: 'acme/web', head: 'def5678def5678def5678', at: '2026-11-12T15:01:00.000Z' }

test('the chat line says which review is ready, its one answer for the change and why, and how to open it', () => {
  assert.equal(
    readyLine(change),
    'The change review of "Round the total" in shop is ready: risky to deploy. 2 parts can break. It needs a fix, not only a look. Open it from its card in Work, or from Work › Ready for Review.',
  )
  assert.equal(
    readyLine({ ...change, summary: { ...summary, level: 'mid', critical: false, needsYou: 0, worthALook: 1 } }),
    'The change review of "Round the total" in shop is ready: safe to deploy. Nothing found that breaks. 1 part was not shown working by a test that ran. Open it from its card in Work, or from Work › Ready for Review.',
  )
  assert.equal(
    readyLine({ ...change, summary: { ...summary, level: 'safe', critical: false, needsYou: 0, worthALook: 0 } }),
    'The change review of "Round the total" in shop is ready: safe to deploy. Every part is shown to work, or cannot break anything. Open it from its card in Work, or from Work › Ready for Review.',
  )
  assert.equal(readyLine(pull), 'The review of acme/web#12 "Tighten the login form" is ready. Open it from Work › Ready for Review.')
  // A pull request's change review gives its answer too, with the review's own reason when it has one.
  assert.equal(
    readyLine({ ...pull, summary: { ...summary, critical: false, needsYou: 1, worthALook: 0, deploy: 'risky', why: 'A wrong password now signs the user in.' } }),
    'The review of acme/web#12 "Tighten the login form" is ready: risky to deploy. A wrong password now signs the user in. Open it from Work › Ready for Review.',
  )
})

test('hobkin is told in its chat once, as its own notice naming the review, and asked to show it', async (t) => {
  const home = temporaryDirectory(t)
  let shown = 0
  const tell = chatTeller({ data: () => home, refresh: () => (shown += 1) })
  await tell(change)
  await tell(change)
  const saved = readFileSync(join(home, 'runtime', 'client-notices.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line) as Record<string, unknown>)
  assert.deepEqual(saved.map(({ key, tone, review }) => [key, tone, review]), [['review-ready:change:shop:4c9e21@4c9e21aa4c9e:2026-11-12T15:00:05.000Z', 'useful', 'change:shop:4c9e21']])
  assert.equal(saved[0]!.line, readyLine(change))
  assert.equal(shown, 1, 'the same news a second time adds nothing')

  // While hobkin is not open nothing is told, and nothing is held up.
  const logged: string[] = []
  const quiet = chatTeller({
    data: () => {
      throw new Error('hobkin is still starting.')
    },
    refresh: () => (shown += 1),
    log: (line) => logged.push(line),
  })
  await quiet(pull)
  assert.equal(shown, 1)
  assert.match(logged[0] ?? '', /pr:acme\/web\/12.*hobkin is still starting/)

  // A hobkin checkout from before its client notices runs the host all the same: the review is only not told.
  const older = chatTeller({
    data: () => home,
    refresh: () => (shown += 1),
    log: (line) => logged.push(line),
    notices: async () => Promise.reject(new Error("Cannot find module 'hobkin/src/cli/client-notices.mjs'")),
  })
  await older(pull)
  assert.equal(shown, 1)
  assert.match(logged[1] ?? '', /Cannot find module/)
})

test('confirmed merge marks existing ready review news once and leaves other reviews alone', async (t) => {
  const home = temporaryDirectory(t)
  let shown = 0
  const options = { data: () => home, refresh: () => (shown += 1) }
  await chatTeller(options)(change)
  await chatTeller(options)(pull)
  const pending = readyReviewIds(options)
  const merged = mergedReviewTeller(options)
  assert.deepEqual(await pending(), [change.id, pull.id])
  await merged('not-found')
  await merged(change.id)
  await merged(change.id)
  assert.equal(shown, 3)
  assert.deepEqual(await pending(), [pull.id])
})
