import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { callsFromChanged, packOrigins, runsFromOf } from '../src/origins.ts'
import { readPack } from '../src/scan.ts'
import type { Scan, ScanAnchor } from '../src/types.ts'

const anchor: ScanAnchor = { id: 'n1', symbol: 'PostsHelper#link_user_tags', kind: 'method', path: 'app/helpers/posts_helper.rb', startLine: 3, endLine: 9, changedLines: [4], tests: [] }

/** A pack where the helper is called by a render method, which a routed controller action and a job both call. */
const scan = (): Scan => ({
  anchors: [anchor],
  nodes: {
    n1: { id: 'n1', symbol: anchor.symbol, kind: 'method', path: anchor.path, startLine: 3, endLine: 9 },
    n2: { id: 'n2', symbol: 'PostsHelper#render_post', kind: 'method', path: 'app/helpers/posts_helper.rb', startLine: 12, endLine: 20 },
    n3: { id: 'n3', symbol: 'TopicsController#show', kind: 'method', path: 'app/controllers/topics_controller.rb', startLine: 5, endLine: 11, entry: { kind: 'controller', exact: true, routes: [{ verbs: ['GET'], path: '/t/:id', file: 'config/routes.rb', line: 3 }] } },
    n4: { id: 'n4', symbol: 'DigestJob#perform', kind: 'method', path: 'app/jobs/digest_job.rb', startLine: 2, endLine: 8 },
  },
  edges: [
    { from: 'n2', to: 'n1', relationship: 'called_by', resolution: 'exact', line: 14, guards: [{ line: 13, text: 'if post.mentions?', branch: 'then' }] },
    { from: 'n3', to: 'n2', relationship: 'called_by', resolution: 'exact', line: 7 },
    { from: 'n4', to: 'n2', relationship: 'called_by', resolution: 'static_candidate', line: 4, note: 'enqueue' },
    { from: 'n9', to: 'n1', relationship: 'called_by', resolution: 'exact', line: 2, note: 'test' },
  ],
  dangling: [],
  tests: [],
  files: [],
  coverage: { truncated: false, truncatedBy: 'none', skippedAnchors: 0, unresolved: 0, notes: [] },
})

const jobs = (path: string) => (path.includes('/jobs/') ? 'job' : undefined)

test('the pack shows the ways in it holds: the scan\'s entry with its route, and a path rule\'s, each with the way down to the part', () => {
  const { origins, hops } = packOrigins(scan(), anchor, jobs)
  assert.equal(hops, 2)
  assert.deepEqual(origins, [
    {
      kind: 'route', label: 'GET /t/:id', route: { verbs: ['GET'], path: '/t/:id' }, exact: true, by: 'scan', symbol: 'TopicsController#show', hops: 3,
      chain: [
        { symbol: 'GET /t/:id', path: 'config/routes.rb', line: 3, call_line: 3, door: true },
        { symbol: 'TopicsController#show', path: 'app/controllers/topics_controller.rb', line: 5, call_line: 7 },
        { symbol: 'PostsHelper#render_post', path: 'app/helpers/posts_helper.rb', line: 12, call_line: 14, guard: 'if post.mentions?' },
      ],
    },
    {
      kind: 'job', label: 'DigestJob#perform', exact: false, by: 'path', symbol: 'DigestJob#perform', hops: 2,
      chain: [
        { symbol: 'DigestJob#perform', path: 'app/jobs/digest_job.rb', line: 2, call_line: 4, enqueues: true },
        { symbol: 'PostsHelper#render_post', path: 'app/helpers/posts_helper.rb', line: 12, call_line: 14, guard: 'if post.mentions?' },
      ],
    },
  ])
})

test('a part that is itself where work enters is its own origin, with no way to it', () => {
  const action = { ...anchor, entry: { kind: 'handler', exact: true, label: 'review.prepare' } }
  assert.deepEqual(packOrigins({ ...scan(), edges: [] }, action, () => undefined).origins, [{ kind: 'handler', label: 'review.prepare', exact: true, by: 'scan', symbol: anchor.symbol, chain: [], hops: 0 }])
})

test('more than three origins are counted, the nearest kept, and a cut walk is said beside them', () => {
  const origin = (hops: number, line: number) => ({ kind: 'job', label: `J${line}`, exact: true, by: 'scan' as const, symbol: `J${line}`, hops, chain: [{ symbol: `J${line}`, path: 'app/jobs/j.rb', line }] })
  const said = runsFromOf({ origins: [origin(3, 1), origin(1, 2), origin(2, 3), origin(4, 4)], looked: 1, callers: 2, testCallers: 0, testRefs: 0, listed: true, walked: { stop: { hops: 6, stopped: 'limit' } } })
  assert.deepEqual(said.found === 'origins' && said.origins.map((entry) => entry.label), ['J2', 'J3', 'J1'])
  assert.deepEqual(said.found === 'origins' && [said.more, said.cut], [1, '1 more way in was found. Other ways out were followed for 6 calls, and the way goes on further: what is above that was not looked for.'])
})

test('bounded origin classification agrees with the model for every evidence combination', () => {
  for (let candidates = 0; candidates <= 4; candidates++) {
    for (const production of [false, true]) {
      for (const tests of [false, true]) {
        const origins = Array.from({ length: candidates }, (_, index) => ({ kind: 'job', label: `J${index}`, exact: true, by: 'scan' as const, symbol: `J${index}`, hops: candidates - index, chain: [{ symbol: `J${index}`, path: 'jobs.ts', line: index + 1 }] }))
        const actual = runsFromOf({ origins, looked: 1, callers: Number(production), testCallers: Number(tests), testRefs: 0, listed: true })
        const expected = candidates > 0 ? 'origins' : !production && tests ? 'only-tests' : 'none'
        const allowed = (found: string, kept: number) => found === expected && kept === Math.min(candidates, 3)
        assert.ok(allowed(actual.found, actual.found === 'origins' ? actual.origins.length : 0))
        assert.equal(allowed(expected === 'none' ? 'only-tests' : 'none', 0), false)
        if (actual.found === 'origins') assert.deepEqual(actual.origins.map((origin) => origin.hops), Array.from({ length: Math.min(candidates, 3) }, (_, index) => index + 1))
      }
    }
  }
})

test('a part no production code calls and tests refer to is one only tests call, as a pack lists tests apart from callers', () => {
  assert.deepEqual(runsFromOf({ origins: [], looked: 0, callers: 0, testCallers: 0, testRefs: 3, listed: true }), { found: 'only-tests', tests: 3 })
  assert.deepEqual(runsFromOf({ origins: [], looked: 0, callers: 0, testCallers: 0, testRefs: 0, listed: true }), { found: 'none', hops: 0, why: 'The scan found nothing that calls it.' })
  assert.deepEqual(runsFromOf({ origins: [], looked: 0, callers: 0, testCallers: 0, testRefs: 0, listed: true, truncated: false, callersComplete: true }).found, 'none')
})

test('no caller from a scan that ran out of time, or did not finish listing callers, is no caller looked for: never none, never only tests', () => {
  const none = { origins: [], looked: 0, callers: 0, testCallers: 2, testRefs: 1, listed: true }
  assert.deepEqual(runsFromOf({ ...none, truncated: true }), { found: 'not-looked', why: 'Callers were not looked for: the scan ran out of time.' })
  assert.deepEqual(runsFromOf({ ...none, truncated: true, callersComplete: false }), { found: 'not-looked', why: 'Callers were not looked for: the scan ran out of time.' })
  assert.deepEqual(runsFromOf({ ...none, callersComplete: false }), { found: 'not-looked', why: 'Callers were not looked for: the scan did not finish listing callers.' })
  // A caller found is a caller, whatever else the scan left out.
  assert.equal(runsFromOf({ ...none, callers: 1, truncated: true, callersComplete: false }).found, 'none')
})

test('a part with callers is said to have looked at least one call out, even when the pack had none of their definitions', () => {
  assert.deepEqual(runsFromOf({ origins: [], looked: 0, callers: 2, testCallers: 0, testRefs: 0, listed: true }), {
    found: 'none',
    hops: 1,
    why: 'Nothing within 1 call of it is where work enters, and what calls its callers was not looked for.',
  })
})

test('a changed definition that calls the part is one of its callers on the way in, though the pack lists no called_by edge for it; a test and an unresolved call are not', () => {
  const changed = (id: string, symbol: string, path: string, kind = 'method'): ScanAnchor => ({ id, symbol, kind, path, startLine: 20, endLine: 30, changedLines: [22], tests: [] })
  const index = { ...changed('n5', 'TopicsController#index', 'app/controllers/topics_controller.rb'), entry: { kind: 'controller', exact: true } }
  const spec = changed('n6', 'renders mentions', 'test/helpers/posts_helper_test.rb', 'test')
  const helper = changed('n7', 'PostsHelper#render_all', 'app/helpers/posts_helper.rb')
  const base = scan()
  const withCalls: Scan = {
    ...base,
    anchors: [anchor, index, spec, helper],
    nodes: Object.fromEntries([...Object.entries(base.nodes), ...[index, spec, helper].map((item) => [item.id, { id: item.id, symbol: item.symbol, kind: item.kind, path: item.path, startLine: item.startLine, endLine: item.endLine, ...(item.entry ? { entry: item.entry } : {}) }] as const)]),
    edges: [
      { from: 'n5', to: 'n1', name: 'link_user_tags', relationship: 'calls', resolution: 'exact', line: 24 },
      { from: 'n6', to: 'n1', name: 'link_user_tags', relationship: 'calls', resolution: 'exact', line: 25 },
      { from: 'n7', to: 'n1', name: 'link_user_tags', relationship: 'calls', resolution: 'unresolved', line: 26 },
    ],
  }
  const { origins, hops } = packOrigins(withCalls, anchor, () => undefined)
  assert.deepEqual(origins, [{ kind: 'controller', label: 'TopicsController#index', exact: true, by: 'scan', symbol: 'TopicsController#index', hops: 1, chain: [{ symbol: 'TopicsController#index', path: 'app/controllers/topics_controller.rb', line: 20, call_line: 24 }] }])
  assert.equal(hops, 1)
  assert.deepEqual(callsFromChanged(withCalls, 'n1').map((edge) => edge.from), ['n5'])
})

test('each way in a real pack names at a call site is an origin: a handler by its key, a route by its verbs and path, a listener, a task', () => {
  const packs = JSON.parse(readFileSync(new URL('./fixtures/entry-packs.json', import.meta.url), 'utf8')) as Record<'js' | 'rails', unknown>
  const js = readPack(packs.js)
  const originsOf = (symbol: string) => packOrigins(js, js.anchors.find((anchor) => anchor.symbol === symbol)!, () => undefined).origins
  assert.deepEqual(originsOf('Reviews.prepare').map((origin) => [origin.kind, origin.label, origin.exact, origin.symbol]), [
    ['handler', 'review.prepare', false, 'reviewHandlers'],
    ['handler', 'review.again', false, 'reviewHandlers'],
  ])
  const sync = originsOf('sync')
  assert.deepEqual(sync[0], { kind: 'handler', label: 'again', exact: true, by: 'scan', symbol: 'sync', chain: [], hops: 0 })
  // Two keys of one object are two ways in, not one.
  assert.deepEqual(sync.filter((origin) => origin.symbol === 'commands').map((origin) => origin.label), ['sync', 'again'])
  assert.deepEqual(
    sync.filter((origin) => origin.kind === 'route').map((origin) => [origin.label, origin.exact]),
    [['POST /sync', true], ['GET /reviews/:id/sync', true], ['PUT/PATCH /hono/sync', true], ['DELETE /sync/:id', true], ['GET/POST/PUT/PATCH/DELETE /any', false]],
  )
  assert.ok(sync.some((origin) => origin.kind === 'listener' && origin.label === 'review.sync' && origin.exact))
  const rails = readPack(packs.rails)
  const prune = rails.anchors.find((anchor) => anchor.symbol === 'Cleanup.prune')!
  assert.deepEqual(packOrigins(rails, prune, () => undefined).origins.map((origin) => [origin.kind, origin.label, origin.hops]), [['task', 'cleanup', 1]])
})
