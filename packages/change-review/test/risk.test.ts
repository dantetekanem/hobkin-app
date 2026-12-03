import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { floor } from '../src/floor.ts'
import { readReviewAnswer } from '../src/model.ts'
import { applyRiskEvents, checkInvariants, nodeLevelOf } from '../src/risk.ts'
import type { Effect, Exposure, Finding, FloorExtras, Proof, ReviewNode, RiskEvent, Undo } from '../src/types.ts'

interface Spec extends FloorExtras {
  effect?: Effect
  proof?: Proof
  exposure?: Exposure
  undo?: Undo
}

const node = (id: string, spec: Spec = {}): ReviewNode => {
  const { effect = 'behaviour', proof = 'lifecycle', exposure = 'everyone', undo = 'rollback', ...extras } = spec
  return {
    id,
    kind: 'function',
    symbol: id,
    path: `app/${id}.rb`,
    lines: [1, 9],
    change: 'modified',
    changed_lines: [3],
    entries: [],
    facts: {
      effect: { value: effect, evidence: 'test' },
      proof: { value: proof, evidence: 'test' },
      exposure: { value: exposure, evidence: 'test' },
      undo: { value: undo, evidence: 'test' },
    },
    extras,
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: null,
    critical: false,
    findings: [],
    watch: null,
    questions: [],
  }
}

const event = (patch: Partial<RiskEvent> & { node: string }): RiskEvent => ({
  level: 'high',
  direction: 'up',
  aspect: 'behaviour',
  evidence: 'The retry loop calls charge twice when the first call times out.',
  ...patch,
})

const apply = (nodes: ReviewNode[], events: RiskEvent[]) => applyRiskEvents(nodes, events)
const levelOf = (nodes: ReviewNode[], id: string) => nodes.find((n) => n.id === id)?.level?.current

describe('nodeLevelOf', () => {
  it('starts at the floor with its reason', () => {
    const level = nodeLevelOf(floor({ effect: 'behaviour', proof: 'none', exposure: 'everyone', undo: 'rollback' }))
    assert.deepEqual([level.floor, level.current, level.if], ['mid', 'mid', []])
    assert.equal(level.why[0], 'No test that ran shows these lines work.')
  })
})

describe('applyRiskEvents', () => {
  it('keeps an exposed old failure separate from merge risk, but blocks a regression', () => {
    const old = event({ node: 'a', origin: 'pre-existing', comparison: 'The same input fails at base and head; the diff only adds validation.', critical: true })
    const regression = event({ node: 'b', origin: 'introduced', comparison: 'The consumer passes at base and fails at head with the same input.', critical: true, grounding: { kind: 'code-path', trigger: 'the first charge times out', trace: [
      { role: 'consumer', path: 'app/caller.rb', line: 1, side: 'head', quote: 'b(order)' },
      { role: 'change', path: 'app/b.rb', line: 1, side: 'base', quote: 'charge_once(order)' },
      { role: 'change', path: 'app/b.rb', line: 1, side: 'head', quote: 'charge_twice(order)' },
    ] } })
    const nodes = [node('a'), node('b')]
    nodes[1]!.callSites = [{ id: 'caller', symbol: 'caller', path: 'app/caller.rb', line: 1, text: 'b(order)', resolution: 'exact', guards: [] }]
    const parsed = readReviewAnswer(JSON.stringify({ events: [old, regression] }), { nodes, units: [], claims: [] })
    assert.deepEqual(parsed.problems, [])
    const result = applyRiskEvents(nodes, parsed.events, (path, side) => path === 'app/caller.rb' ? 'b(order)' : side === 'base' ? 'charge_once(order)' : 'charge_twice(order)')
    assert.equal(result.rejected.length, 0)
    assert.equal(levelOf(result.nodes, 'a'), 'safe')
    assert.equal(result.nodes[0]?.critical, false)
    assert.ok(result.nodes[0]!.findings.some((finding) => /Pre-existing; nonblocking/.test(finding.text)))
    assert.equal(levelOf(result.nodes, 'b'), 'high')
    assert.equal(result.nodes[1]?.critical, true)
    assert.equal(result.nodes[0]?.level?.why.some((why) => why.includes('retry loop')), false)
    const independent = apply([node('a', { broken: 'The diff removes a function still called by checkout.' })], [old])
    assert.equal(levelOf(independent.nodes, 'a'), 'high')
    assert.equal(independent.nodes[0]?.critical, true)
  })

  it('does not treat a missing base comparison as proof of an old failure', () => {
    const result = apply([node('a')], [event({ node: 'a', origin: 'pre-existing' })])
    assert.equal(result.rejected.length, 1)
  })

  it('raises freely, lowers only with evidence, never to safe where no test showed the change, and replays the same', () => {
    const nodes = [node('a'), node('b', { proof: 'none' }), node('c', { effect: 'data', proof: 'none' })]
    const events: RiskEvent[] = [
      event({ node: 'a', level: 'high' }),
      event({ node: 'a', level: 'mid', direction: 'down' }),
      event({ node: 'a', level: 'mid', direction: 'down', evidence_kind: 'equivalent' }),
      event({ node: 'b', level: 'safe', direction: 'down', evidence_kind: 'equivalent' }),
      event({ node: 'b', level: 'mid', direction: 'down', evidence_kind: 'off-path-identical' }),
      event({ node: 'c', level: 'mid', direction: 'down', evidence_kind: 'additive-schema' }),
    ]
    const first = apply(nodes, events)
    assert.equal(levelOf(first.nodes, 'a'), 'mid')
    assert.equal(levelOf(first.nodes, 'b'), 'mid')
    assert.equal(levelOf(first.nodes, 'c'), 'mid')
    assert.deepEqual(first.rejected.map((r) => events.indexOf(r.event)), [1, 3])
    const second = apply(first.nodes, events)
    assert.deepEqual(second.nodes, first.nodes)
    assert.deepEqual(apply(nodes, events).nodes, first.nodes)
    assert.deepEqual(checkInvariants(first.nodes), [])
  })

  it('a node that direct tests alone prove holds its floor: mid never becomes safe on an argument, and comes back to mid after a raise', () => {
    const lower = (level: 'safe' | 'mid') => event({ node: 'direct', level, direction: 'down', evidence_kind: 'equivalent', evidence: 'The existing request tests run the changed lines and pass.' })
    const { nodes: after, rejected } = apply([node('direct', { proof: 'isolated' })], [lower('safe'), event({ node: 'direct', level: 'high' }), lower('mid')])
    assert.deepEqual([after[0]?.level?.floor, after[0]?.level?.current], ['mid', 'mid'])
    assert.equal(rejected.length, 1)
    assert.match(rejected[0]?.reason ?? '', /only a test that runs lowers it/)
    assert.deepEqual(after[0]?.findings[0], { rule: 'direct-tests-only', text: 'direct tests fail without the change; no request test goes through it', by: 'floor' })
    assert.deepEqual(checkInvariants(after), [])
  })

  it('a changed contract no test hobkin ran shows working holds its mid floor: an argument never makes it safe', () => {
    const lower = (id: string): RiskEvent => event({ node: id, level: 'safe', direction: 'down', evidence_kind: 'equivalent', evidence: 'Every consumer reads the new column through the same accessor.' })
    const proofs = ['none', 'mocked', 'isolated', 'unknown', 'ci-passed'] as const
    const { nodes: after, rejected } = apply(proofs.map((proof) => node(proof, { effect: 'data', proof })), proofs.map(lower))
    assert.deepEqual(after.map((n) => [n.level?.rule, n.level?.current]), proofs.map(() => [4, 'mid']))
    assert.equal(rejected.length, proofs.length)
    assert.match(rejected[0]!.reason, /floor rule 4/)
    // A test that went through a request to it, or a part no test applies to, is lowered on named evidence as before.
    const argued = apply([node('shown', { effect: 'data', proof: 'lifecycle' }), node('constant', { effect: 'data', proof: 'not-applicable' })], [lower('shown'), { ...lower('constant'), evidence_kind: 'unreferenced' }])
    assert.deepEqual(argued.rejected, [])
    assert.deepEqual(argued.nodes.map((n) => n.level?.current), ['safe', 'safe'])
  })

  it('does not change its input', () => {
    const nodes = [node('a')]
    const copy = structuredClone(nodes)
    apply(nodes, [event({ node: 'a' })])
    assert.deepEqual(nodes, copy)
  })

  it('rejects an unknown node, short evidence and bad enums', () => {
    const { nodes, rejected } = apply([node('a')], [
      event({ node: 'zzz' }),
      event({ node: 'a', evidence: 'too short' }),
      event({ node: 'a', level: 'urgent' as never }),
      event({ node: 'a', aspect: 'vibes' as never }),
      event({ node: 'a', evidence_kind: 'trust-me' as never }),
      event({ node: 'a', level: 'mid', critical: true }),
    ])
    assert.equal(rejected.length, 6)
    assert.match(rejected[0]?.reason ?? '', /unknown node/)
    assert.equal(levelOf(nodes, 'a'), 'safe')
  })

  it('keeps critical only on high, and a node lowered from high loses it', () => {
    const marked = apply([node('a')], [event({ node: 'a', critical: true })])
    assert.equal(marked.nodes[0]?.critical, true)
    const lowered = apply([node('a')], [
      event({ node: 'a', critical: true }),
      event({ node: 'a', level: 'mid', direction: 'down', evidence_kind: 'equivalent' }),
    ])
    assert.deepEqual([lowered.nodes[0]?.level?.current, lowered.nodes[0]?.critical], ['mid', false])
  })

  it('an event at the same level adds its evidence, questions, watch and suggestion only', () => {
    const q = { text: 'Is retry idempotent?', why: 'Not visible in the code.' }
    const watch = { signals: [{ kind: 'metric' as const, name: 'charge.retries', at: 'app/a.rb:3' }], gaps: ['no count on failure'] }
    const e = event({ node: 'a', level: 'mid', direction: 'sideways', questions: [q], watch, suggest: { kind: 'add-test', text: 'Add a request test.', to: 'safe' }, rule: 'retry' })
    const { nodes } = apply([node('a')], [e, e])
    const a = nodes[0]
    assert.equal(a?.level?.current, 'mid')
    assert.deepEqual(a?.level?.why.length, 2)
    assert.deepEqual(a?.level?.if, [{ text: 'Add a request test.', level: 'safe' }])
    assert.equal(a?.questions.length, 1)
    assert.equal(a?.watch?.signals.length, 1)
    assert.deepEqual(a?.findings.map((f) => [f.rule, f.by]), [['behaviour-changed-no-test-changed', 'floor'], ['retry', 'model']])
  })

  it('a level a failing test set is a floor: no later event lowers it, whatever evidence it names', () => {
    const failing = event({ node: 'a', level: 'high', aspect: 'failure', rule: 'failing-test', by: 'proof', evidence: 'test/flow/checkout.test.ts fails at head, before anything is changed.' })
    const hung = event({ node: 'b', level: 'high', aspect: 'failure', rule: 'test-timeout', by: 'proof', evidence: 'test/flow/cart.test.ts did not finish within 180 seconds at head.' })
    const lower = (id: string) => event({ node: id, level: 'mid', direction: 'down', evidence_kind: 'equivalent', evidence: 'The existing request tests run the changed lines and pass.' })
    const { nodes, rejected } = apply([node('a'), node('b')], [failing, lower('a'), hung, lower('b')])
    assert.deepEqual([levelOf(nodes, 'a'), levelOf(nodes, 'b')], ['high', 'high'])
    assert.equal(rejected.length, 2)
    assert.match(rejected[0]?.reason ?? '', /fails or hangs at head/)
  })

  it('uses by when set', () => {
    const { nodes } = apply([node('a')], [event({ node: 'a', by: 'blind-check' })])
    assert.equal(nodes[0]?.findings.at(-1)?.by, 'blind-check')
  })
})

describe('checkInvariants', () => {
  it('lists critical without high and safe without a running test', () => {
    const [a, b] = [node('a'), node('b', { exposure: 'nobody-yet', undo: 'flag', proof: 'isolated', conditionOnProven: true, offPathProven: true })]
    assert(a && b)
    a.level = { floor: 'mid', rule: 7, current: 'mid', why: [], if: [] }
    a.critical = true
    b.level = { floor: 'safe', rule: 11, current: 'safe', why: [], if: [] }
    const found = checkInvariants([a, b])
    assert.deepEqual(found.map((v) => v.node), ['a', 'b'])
  })
  it('lets a rule 2 safe node stand without proof', () => {
    const t = node('t', { effect: 'text', proof: 'none' })
    t.level = { floor: 'safe', rule: 2, current: 'safe', why: [], if: [] }
    assert.deepEqual(checkInvariants([t]), [])
  })
  it('lists a safe node whose tests ran only in CI: hobkin did not run them', () => {
    const ci = node('ci', { proof: 'ci-passed' })
    ci.level = { floor: 'mid', rule: 5, current: 'safe', why: [], if: [] }
    assert.match(checkInvariants([ci])[0]?.text ?? '', /safe with proof ci-passed/)
  })
  it('lists a high node with no named break: missing proof, a gap, a guess or callers not all listed is no break', () => {
    const high = (id: string, spec: Spec, findings: Finding[] = []) => {
      const made = node(id, spec)
      made.level = { floor: 'mid', rule: 5, current: 'high', why: [], if: [] }
      made.findings = findings
      return made
    }
    const named = [
      high('broken', { broken: 'app/a.rb:4 still calls the removed charge.' }),
      high('undone', { undo: 'none' }),
      high('failing', {}, [{ rule: 'failing-test', text: 'test/a_test.rb fails here with the change in place.', by: 'proof' }]),
      high('dangling', {}, [{ rule: 'dangling-reference', text: 'charge is removed while app/a.rb:4 still refers to it.', by: 'search' }]),
      high('raised', {}, [{ rule: 'retry-doubles-charge', text: 'The retry loop calls charge twice when the first call times out.', by: 'model' }]),
    ]
    assert.deepEqual(checkInvariants(named), [])
    const unnamed = [
      high('floor-only', {}, [{ rule: 'not-shown-by-a-test', text: 'no test that ran shows the change', by: 'floor' }]),
      high('unlisted', { undo: 'none', exposure: 'not-established' }),
      high('flagged', { undo: 'none', exposure: 'nobody-yet', proof: 'none' }),
      ...['pre-existing', 'coverage-gap', 'hypothesis', 'model-only', 'unresolved-reference', 'not-mapped', 'added-by-reviewer'].map((rule) => high(rule, {}, [{ rule, text: `What the ${rule} finding says.`, by: 'model' }])),
    ]
    const found = checkInvariants(unnamed)
    assert.deepEqual(found.map((violation) => violation.node), unnamed.map((made) => made.id))
    assert.match(found[0]!.text, /high with no named break/)
  })
})

describe('a broken reference', () => {
  it('stays high and critical whatever evidence an event names: search found it, so only search changes it', () => {
    const broken = node('legacy_discount', { effect: 'interface', proof: 'not-applicable', broken: 'Cart#discounted_subtotal still calls legacy_discount, which this diff removes.' })
    const { nodes, rejected } = apply([broken], [event({ node: 'legacy_discount', level: 'safe', direction: 'down', evidence_kind: 'unreferenced', evidence: 'The model says nothing calls legacy_discount any more.' })])
    assert.equal(levelOf(nodes, 'legacy_discount'), 'high')
    assert.equal(nodes[0]!.critical, true)
    assert.match(rejected[0]?.reason ?? '', /rule 1/)
  })
})
