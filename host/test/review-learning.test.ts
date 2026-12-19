import assert from 'node:assert/strict'
import { test, type TestContext } from 'node:test'
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { atomicJson, initialize } from 'hobkin/src/cli/config.mjs'
import { runLearningCommand } from 'hobkin/src/cli/learning/commands.mjs'
import type { ReviewTarget } from '#shared/review/ids.ts'
import { assessmentFolder } from '../src/review/assessment.ts'
import { reviewLearning } from '../src/review/learning.ts'
import { checkLessons, type LearningNode } from '../../packages/change-review/src/learning.ts'
import { temporaryDirectory } from './support.ts'

const range = { base: 'a'.repeat(40), head: 'b'.repeat(40) }
const change = { kind: 'change', slug: 'shop', item: '1' } as const
const pull = { kind: 'pull', owner: 'org', repo: 'shop', number: 2 } as const
const part: LearningNode = {
  id: 'n1', path: 'billing/private.rb', symbol: 'refund', change: 'modified', kind: 'function',
  facts: {
    effect: { value: 'data', evidence: 'private' }, proof: { value: 'isolated', evidence: '' },
    exposure: { value: 'everyone', evidence: '' }, undo: { value: 'none', evidence: '' },
  },
  tests: [{ path: 'test/private.rb', found: 'scan', at_head: 'passed', shows: 'proves', lifecycle: false, relation: 'edited' }],
}

function fixture(t: TestContext) {
  const root = temporaryDirectory(t)
  const initial = initialize(root, { cwd: root, legacySources: [] })
  const config = (enabled: boolean) => atomicJson(join(root, 'config.json'), { ...initial, learning: { enabled } })
  config(true)
  const checkout = join(root, 'checkout')
  mkdirSync(checkout)
  const git = (...args: string[]) => execFileSync('git', ['-C', checkout, ...args], { stdio: 'ignore' })
  git('init', '-q')
  git('remote', 'add', 'origin', 'https://github.com/Org/Shop.git')
  mkdirSync(join(root, 'work'), { recursive: true })
  writeFileSync(join(root, 'work', 'projects.jsonl'), JSON.stringify({ slug: 'shop', state: 'chosen', path: checkout }) + '\n')
  const logs: string[] = []
  const open = () => {
    const store = reviewLearning(root, { data: () => root, log: line => logs.push(line) })
    return { ...store, history: (target: ReviewTarget) => store.observations(target)?.history() ?? [] }
  }
  const learning = open()
  function finish(target: ReviewTarget, summary: object = {}, graph: object = {}) {
    const folder = assessmentFolder(root, target, range.head)
    atomicJson(join(folder, 'summary.json'), { range, at: new Date().toISOString(), learningProject: learning.observations(target)?.project, ...summary })
    atomicJson(join(folder, 'graph.json'), { schema: 'review-graph/1', test_evidence_version: 1, ...range, nodes: [part], ...graph })
  }
  return { root, git, logs, open, config, finish, learning }
}

test('a confirmed range becomes a private project example, available on restart for a different item or linked PR, once', t => {
  const { learning, root, open, finish } = fixture(t)
  finish(change)
  assert.deepEqual(learning.history(change), [])
  learning.record(change, range, 'accepted-merge')
  learning.record(change, range, 'accepted-merge')
  const resumed = open()
  const rows = resumed.history({ ...change, item: '2' })
  assert.equal(rows.length, 1)
  assert.equal(rows[0]?.head, range.head)
  assert.deepEqual(resumed.history(pull), rows)
  assert.deepEqual(resumed.history({ ...pull, host: 'other' }), [])
  assert.deepEqual(resumed.history({ ...pull, owner: 'different' }), [])
  assert.deepEqual(resumed.history({ ...change, slug: 'other' }), [])
  assert.deepEqual(checkLessons(rows, 'd'.repeat(40), [{ ...part, tests: [] }]), [{ node: 'n1', tests: 'not-confirmed' }])
  const folder = join(root, 'client', 'review-learning')
  const file = join(folder, readdirSync(folder)[0]!)
  assert.equal(statSync(file).mode & 0o077, 0)
  assert.doesNotMatch(readFileSync(file, 'utf8'), /private|billing|refund|org\/shop/i)
  resumed.forget(change)
  assert.deepEqual(open().history(pull), [])
})

test('repointing the same checkout cannot recall or teach the other repository, even mid-review', t => {
  const { git, learning, finish } = fixture(t)
  finish(change)
  learning.record(change, range, 'accepted-merge')
  assert.equal(learning.history(pull).length, 1)
  const pending = learning.observations(change)!
  git('remote', 'set-url', 'origin', 'git@github.com:org/new.git')
  assert.deepEqual(learning.history(change), [])
  const next = { ...pull, repo: 'new' }
  learning.record(change, range, 'accepted-merge')
  assert.deepEqual(learning.history(next), [], 'the assessment was for the old repository')
  finish(change)
  learning.record(change, range, 'accepted-merge')
  assert.equal(learning.history(next).length, 1)
  assert.deepEqual(pending.history(), [], 'a review already in progress cannot read either repository')
  learning.forget(change)
  assert.deepEqual(learning.history(next), [])
  assert.equal(learning.history(pull).length, 1)
})

test('a local-only checkout stays local; an unknown mapping never uses its old observations', t => {
  const { git, learning, finish } = fixture(t)
  git('remote', 'remove', 'origin')
  finish(change)
  learning.record(change, range, 'accepted-merge')
  assert.equal(learning.history(change).length, 1)
  assert.deepEqual(learning.history(pull), [])
  git('remote', 'add', 'upstream', 'https://example.org/other/repo')
  assert.equal(learning.observations(change), undefined)
})

test('a named-host alias cannot transfer observations when its endpoint is edited or removed', t => {
  const { root, learning, finish } = fixture(t)
  const named = { ...pull, host: 'work' }
  const setHost = (web?: string) => atomicJson(join(root, 'client', 'code-hosts.json'), {
    hosts: web ? [{ name: 'work', web, git: 'ssh://git/{owner}/{repo}', api: ['host-api'] }] : [],
  })
  setHost('https://first.example')
  finish(named)
  learning.record(named, range, 'approved')
  assert.equal(learning.history(named).length, 1)
  const pending = learning.observations(named)!
  setHost('https://next.example')
  assert.deepEqual(learning.history(named), [])
  learning.record(named, range, 'approved')
  assert.deepEqual(learning.history(named), [])
  finish(named)
  learning.record(named, range, 'approved')
  assert.equal(learning.history(named).length, 1)
  assert.deepEqual(pending.history(), [])
  setHost()
  assert.deepEqual(learning.history(named), [])
})

test('missing, short, carried, wrong-range and obsolete assessments cannot teach', t => {
  const { learning, finish } = fixture(t)
  learning.record(pull, range, 'approved')
  for (const [summary, graph] of [
    [{ learningProject: undefined }, {}], [{ carried: { from: 'x' } }, {}], [{ range: { ...range, base: 'c'.repeat(40) } }, {}],
    [{}, { head: 'd'.repeat(40) }], [{}, { test_evidence_version: 0 }], [{}, { base: 'c'.repeat(40) }],
    [{}, { nodes: [null] }], [{}, { runs: [{ kind: 'baseline', exit_code: 0 }] }],
  ] as const) {
    finish(pull, summary, graph)
    learning.record(pull, range, 'approved')
    assert.deepEqual(learning.history(change), [])
  }
  finish(pull)
  learning.record(pull, { ...range, head: range.head.slice(0, 12) }, 'approved')
  assert.deepEqual(learning.history(change), [])
})

test('a previously prepared lookup respects opt-out, withdrawal and clear at request time', t => {
  const { root, learning, finish, config } = fixture(t)
  finish(pull)
  learning.record(pull, range, 'approved')
  const paused = learning.observations(pull)!
  config(false)
  assert.deepEqual(paused.history(), [])
  config(true)
  const withdrawn = learning.observations(pull)!
  learning.forget(pull)
  assert.deepEqual(withdrawn.history(), [])
  learning.record(pull, range, 'approved')
  const cleared = learning.observations(pull)!
  runLearningCommand(root, ['clear', 'all'])
  assert.deepEqual(cleared.history(), [])
})

test('clear all survives rotation of unrelated learning actions and never revives an older target', t => {
  const { root, learning, finish, open } = fixture(t)
  finish(pull)
  learning.record(pull, range, 'approved')
  assert.equal(open().history(pull).length, 1)
  runLearningCommand(root, ['clear', 'all'])
  assert.deepEqual(learning.history(pull), [])
  const later = { type: 'reply', id: 'other', at: new Date().toISOString() }
  writeFileSync(join(root, 'runtime', 'learning-actions.jsonl'), JSON.stringify(later) + '\n')
  assert.deepEqual(open().history(pull), [])
  finish(change)
  learning.record(change, range, 'accepted-merge')
  assert.equal(open().history(pull).length, 1)
  learning.forget(change)
  assert.deepEqual(open().history(pull), [])
})

test('off stops learning and recall, unreadable state is optional', t => {
  const { root, learning, config, finish, logs } = fixture(t)
  finish(pull)
  config(false)
  learning.record(pull, range, 'approved')
  config(true)
  assert.deepEqual(learning.history(pull), [])
  learning.record(pull, range, 'approved')
  assert.equal(learning.history(pull).length, 1)
  config(false)
  assert.deepEqual(learning.history(pull), [])
  config(true)
  const folder = join(root, 'client', 'review-learning')
  writeFileSync(join(folder, readdirSync(folder)[0]!), '{private')
  assert.deepEqual(learning.history(pull), [])
  assert.doesNotThrow(() => learning.record(pull, range, 'approved'))
  assert.ok(logs.length)
  assert.doesNotMatch(logs.join(''), /private/)
})
