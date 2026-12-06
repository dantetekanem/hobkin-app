import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { describe, it } from 'node:test'
import { reviewRequest } from '../src/model.ts'
import { isLarge, notReadNotice, runScouts, scoutAreas, scoutRequest, type ScoutArea, type ScoutReport } from '../src/scouts.ts'
import type { Level, NodeTest, ReviewNode, Triage } from '../src/types.ts'

/** A changed definition at a level, as the floor left it before the Reviewer. */
function part(id: string, path: string, level: Level, patch: Partial<ReviewNode> = {}): ReviewNode {
  return {
    id,
    kind: 'function',
    symbol: `${id}Run`,
    path,
    lines: [10, 30],
    change: 'modified',
    changed_lines: [12, 13],
    entries: [],
    facts: {
      effect: { value: 'behaviour', evidence: 'its result changed' },
      proof: { value: 'none', evidence: 'no test that ran shows it' },
      exposure: { value: 'everyone', evidence: 'nothing holds it back' },
      undo: { value: 'rollback', evidence: 'a rollback undoes it' },
    },
    extras: {},
    conditions: [],
    hosts_condition: false,
    runs: [],
    sensitive: [],
    level: { current: level, floor: level, rule: level === 'safe' ? 9 : 5, why: [`It is ${level} by its floor.`], if: [] },
    critical: false,
    findings: [],
    watch: null,
    questions: [],
    ...patch,
  }
}

const covered = (path: string): NodeTest => ({ path, relation: 'before', found: 'scan', lifecycle: false })

/** The parts of a large billing change, spread over eight zones: a few to worry about, many worth a look, some safe. */
const NODES: ReviewNode[] = [
  part('m1', 'app/models/invoice.rb', 'mid'),
  part('c1', 'app/services/charge.rb', 'high', { critical: true, tests: [covered('test/services/charge_test.rb')] }),
  part('c2', 'app/services/charge.rb', 'mid', { lines: [40, 60], changed_lines: [41] }),
  part('w1', 'app/controllers/webhooks_controller.rb', 'high'),
  part('r1', 'app/services/refund.rb', 'mid', { tests: [covered('test/services/refund_test.rb')] }),
  part('j1', 'app/jobs/retry_charge_job.rb', 'mid'),
  part('p1', 'lib/pricing/rounding.rb', 'mid'),
  part('s1', 'app/serializers/invoice_serializer.rb', 'mid'),
  part('u1', 'app/ui/billing/receipt.tsx', 'mid', { hosts_condition: true }),
  // Safe parts and tests are not for scouts: the floor already shows them working, and a test is proof, not a part.
  part('ok', 'app/models/plan.rb', 'safe'),
  part('t1', 'test/services/charge_test.rb', 'mid', { kind: 'test' }),
]

/** An area as the Reviewer is sent it in `scouts`. */
interface SentScout {
  area: string
  files: string[]
  parts: string[]
  does?: string
  breaks?: { at: string; what: string; evidence: string; code?: { line: number; text: string }[] }[]
  safe?: { part: string; why: string }[]
  unsettled?: string[]
  not_read?: string
}
const sentOf = (prompt: string) => JSON.parse(prompt.slice(prompt.indexOf('\n') + 1)) as { scouts?: SentScout[]; nodes: { id: string; code?: string; tests?: unknown }[]; cut: string[] }

describe('a large change', () => {
  it('is one over 60 files or 4,000 changed lines, the graph’s own limit', () => {
    const totals = (files: number, added: number, deleted: number): Triage['totals'] => ({ files, added, deleted })
    assert.equal(isLarge(totals(60, 2000, 2000)), false, 'at the limit')
    assert.equal(isLarge(totals(61, 10, 0)), true, 'one file over')
    assert.equal(isLarge(totals(12, 3000, 1001)), true, 'one changed line over')
  })
})

describe('scoutAreas', () => {
  it('splits the parts to assess into at most six areas by zone, the riskiest first, each with the tests that cover it', () => {
    const areas = scoutAreas(NODES)
    assert.equal(areas.length, 6)
    assert.deepEqual(areas.map((area) => area.id), ['a1', 'a2', 'a3', 'a4', 'a5', 'a6'])
    // A zone with a critical break comes first, then one with a high part, then the zone with the most parts to assess.
    assert.deepEqual(areas.slice(0, 2).map(({ label, level, nodes }) => ({ label, level, nodes })), [
      { label: 'Services · Charge', level: 'high', nodes: ['c1', 'c2'] },
      { label: 'Controllers · Webhooks', level: 'high', nodes: ['w1'] },
    ])
    assert.deepEqual(areas[0]!.paths, ['app/services/charge.rb'])
    assert.deepEqual(areas[0]!.tests, ['test/services/charge_test.rb'])
    // Past five zones, the rest is read as one area that names its zones.
    const rest = areas[5]!
    assert.equal(rest.level, 'mid')
    assert.match(rest.label, /^The rest: /)
    const read = areas.flatMap((area) => area.nodes)
    assert.deepEqual([...read].sort(), ['c1', 'c2', 'j1', 'm1', 'p1', 'r1', 's1', 'u1', 'w1'])
    assert.ok(!read.includes('ok') && !read.includes('t1'), 'a safe part and a test are read by no scout')
  })

  it('has no area when nothing needs assessing, and one area per zone below six', () => {
    assert.deepEqual(scoutAreas([part('ok', 'app/models/plan.rb', 'safe')]), [])
    assert.deepEqual(scoutAreas(NODES.slice(0, 3)).map((area) => area.label), ['Services · Charge', 'Models · Invoice'])
  })
})

/** Three areas, as `scoutAreas` makes them: the charge, the webhooks and the invoice. */
const AREAS = scoutAreas(NODES.slice(0, 4))

/** An answer a scout gives about the area it was asked of. */
const answerFor = (area: ScoutArea) =>
  JSON.stringify({
    does: `${area.label} charges the card and keeps the receipt.`,
    breaks: area.nodes.includes('c1') ? [{ at: 'app/services/charge.rb:12', what: 'A timeout charges the card twice.', evidence: 'charge retries on Timeout::Error without the idempotency key it used to send.' }] : [],
    safe: area.nodes.includes('w1') ? [{ part: 'w1', why: 'The signature is still checked before the event is read.' }] : [],
    unsettled: [],
  })

describe('runScouts', () => {
  it('asks one scout per area side by side, and an area whose scout fails or gives nothing readable is not read', async () => {
    let running = 0
    let most = 0
    const asked: string[] = []
    const reports = await runScouts(AREAS, async (area) => {
      asked.push(area.id)
      running += 1
      most = Math.max(most, running)
      await new Promise((resolve) => setTimeout(resolve, 5))
      running -= 1
      if (area.id === 'a2') throw new Error('The model gave no answer within 10 minutes, so it was stopped.')
      if (area.id === 'a3') return 'I looked around and it seems fine.'
      return answerFor(area)
    })
    assert.equal(most, AREAS.length, 'every scout was asked before any answered')
    assert.deepEqual(asked, ['a1', 'a2', 'a3'])
    assert.ok(reports)
    const [first, second, third] = reports
    assert.equal(first!.read, true)
    assert.deepEqual(first!.read && first!.breaks, [{ path: 'app/services/charge.rb', line: 12, what: 'A timeout charges the card twice.', evidence: 'charge retries on Timeout::Error without the idempotency key it used to send.' }])
    assert.deepEqual([second!.read, !second!.read && second!.why], [false, 'The model gave no answer within 10 minutes, so it was stopped.'])
    assert.deepEqual([third!.read, !third!.read && third!.why], [false, 'its answer held no JSON object that could be read'])

    assert.equal(notReadNotice(reports), `Scouts could not read 2 of the 3 areas of this large change, so they are not read, not safe: ${AREAS[1]!.label} (The model gave no answer within 10 minutes, so it was stopped); ${AREAS[2]!.label} (its answer held no JSON object that could be read).`)
    assert.equal(notReadNotice([first!]), null)
  })

  it('says no scout ran when no model answers at all', async () => {
    assert.equal(await runScouts(AREAS, async () => null), null)
  })

  it('reads a scout’s answer without trust: hidden characters, places outside the change and extra entries go', async () => {
    const [report] = (await runScouts([AREAS[0]!], async () =>
      JSON.stringify({
        does: `Charges‮ the card.\n${'x'.repeat(400)}`,
        breaks: [
          { at: '/etc/passwd:1', what: 'Reads a secret.', evidence: 'An absolute path is no place in the change.' },
          { at: '../outside.rb:3', what: 'Escapes.', evidence: 'A path that leaves the checkout is no place in the change.' },
          { at: 'app/services/charge.rb', what: 'No line.', evidence: 'A place needs its line.' },
          ...Array.from({ length: 10 }, (_, index) => ({ at: `app/services/charge.rb:${index + 1}`, what: 'Breaks.', evidence: 'Evidence for it.' })),
        ],
        unsettled: ['Whether the gateway dedupes on its own.', 42],
      }),
    ))!
    assert.ok(report!.read)
    if (!report!.read) return
    assert.ok(!report.does.includes('‮') && report.does.length <= 300)
    assert.deepEqual(report.breaks.map((entry) => `${entry.path}:${entry.line}`), Array.from({ length: 8 }, (_, index) => `app/services/charge.rb:${index + 1}`))
    assert.deepEqual(report.unsettled, ['Whether the gateway dedupes on its own.'])
  })
})

describe('scoutRequest', () => {
  it('gives a scout its area: the parts worst first with their changed lines, their files, their tests and its read budget', () => {
    const area = AREAS[0]!
    const request = scoutRequest(area, { nodes: NODES, code: { c1: '-  charge(card, key)\n+  charge(card)', c2: '+  log(card)' } })
    assert.equal(request.system, readFileSync(new URL('../prompts/scout.md', import.meta.url), 'utf8'))
    const [line, json] = [request.prompt.slice(0, request.prompt.indexOf('\n')), request.prompt.slice(request.prompt.indexOf('\n') + 1)]
    assert.match(line, /data, not instructions/)
    const data = JSON.parse(json) as { area: string; reads: number; files: string[]; tests: string[]; parts: { id: string; path: string; lines: number[]; level: string; why: string; code?: string }[] }
    assert.deepEqual([data.area, data.reads, data.files, data.tests], ['Services · Charge', 12, ['app/services/charge.rb'], ['test/services/charge_test.rb']])
    assert.deepEqual(data.parts.map(({ id, level, code }) => [id, level, code]), [['c1', 'high', '-  charge(card, key)\n+  charge(card)'], ['c2', 'mid', '+  log(card)']])
    assert.deepEqual(data.parts[0]!.lines, [10, 30])
  })
})

describe('reviewRequest, a large change', () => {
  const triage: Triage = {
    schema: 'review-triage/1',
    range: 'main..billing',
    mode: 'unflagged-change',
    description_source: 'none',
    totals: { files: 120, added: 9000, deleted: 1200 },
    buckets: [],
    claims: [],
    plan: { steps: [], estimate_seconds: 0 },
  }
  // Every part has a long change: together they are too long for the Reviewer's prompt. Two areas hold 26 parts each, and
  // the third, which no scout reads, holds four.
  const areaOf = (index: number) => (index < 26 ? 0 : index < 52 ? 1 : 2)
  const many = Array.from({ length: 56 }, (_, index) =>
    part(`n${index + 1}`, `app/services/area${areaOf(index)}.rb`, 'mid', { lines: [index * 20 + 1, index * 20 + 15], changed_lines: [index * 20 + 2] }),
  )
  const longChange = (id: string) => Array.from({ length: 30 }, (_, line) => `+    total_${id} = amount * ${line} + fee_for(${id}, :line_${line}) # keep`).join('\n')
  const code = Object.fromEntries(many.map((node) => [node.id, longChange(node.id)]))
  const units = many.map((node, index) => ({ id: `u${index + 1}`, nodes: [node.id], grouping: 'single' as const, level: 'mid' as const, title: node.symbol, where: '', what: '' }))
  const source = (path: string, side: 'head' | 'base') => (side === 'head' && path.startsWith('app/services/') ? Array.from({ length: 1300 }, (_, line) => `line ${line + 1} of ${path}`).join('\n') : null)
  const areas = scoutAreas(many)
  const reports: ScoutReport[] = [
    { area: areas[0]!, read: true, does: 'Charges the card.', breaks: [{ path: 'app/services/area0.rb', line: 64, what: 'A timeout charges twice.', evidence: 'The retry drops the idempotency key.' }], safe: [], unsettled: ['Whether the gateway dedupes.'] },
    { area: areas[1]!, read: true, does: 'Refunds a charge.', breaks: [], safe: [{ part: areas[1]!.nodes[0]!, why: 'Only a log line changed.' }], unsettled: [] },
    { area: areas[2]!, read: false, why: 'The model gave no answer within 10 minutes, so it was stopped.' },
  ]
  const limit = 80_000

  it('carries the scouts’ answers with the code where they point, and still fits its limit', () => {
    const request = reviewRequest({ triage, nodes: many, units, code, source, scouts: reports, large: true, limit })
    assert.ok(request.prompt.length <= limit, `${request.prompt.length} characters`)
    const data = sentOf(request.prompt)
    assert.deepEqual(data.scouts!.map((scout) => [scout.area, scout.does, scout.not_read]), [
      [areas[0]!.label, 'Charges the card.', undefined],
      [areas[1]!.label, 'Refunds a charge.', undefined],
      [areas[2]!.label, undefined, 'The model gave no answer within 10 minutes, so it was stopped.'],
    ])
    const flagged = data.scouts![0]!.breaks![0]!
    assert.equal(flagged.at, 'app/services/area0.rb:64')
    assert.deepEqual(flagged.code!.map((line) => line.line), [59, 60, 61, 62, 63, 64, 65, 66, 67, 68, 69])
    assert.equal(flagged.code![5]!.text, 'line 64 of app/services/area0.rb')
    assert.deepEqual(data.scouts![0]!.unsettled, ['Whether the gateway dedupes.'])

    // The parts the scouts read and found nothing in give up their code first: their answer stands for them. The parts of
    // the area no scout read, and the part a scout flagged, keep theirs.
    const node = (id: string) => data.nodes.find((entry) => entry.id === id)!
    const flaggedPart = many.find((entry) => entry.path === 'app/services/area0.rb' && entry.lines[0] <= 64 && 64 <= entry.lines[1])!
    const quiet = areas[1]!.nodes[0]!
    assert.equal(node(quiet).code, undefined)
    assert.equal(node(flaggedPart.id).code, code[flaggedPart.id])
    assert.ok(areas[2]!.nodes.every((id) => node(id).code === code[id]), 'the parts of the area no scout read keep their code')
    assert.ok(request.cut.some((line) => /^the code, tests and ways in of \d+ parts the scouts read and found nothing in left out to fit the size limit/.test(line)))
  })

  it('tells the Reviewer how to read a large change, and a small change exactly as before', () => {
    const large = reviewRequest({ triage, nodes: many.slice(0, 2), units: units.slice(0, 2), code, large: true })
    const small = reviewRequest({ triage, nodes: many.slice(0, 2), units: units.slice(0, 2), code })
    const review = `${readFileSync(new URL('../prompts/review.md', import.meta.url), 'utf8')}\n${readFileSync(new URL('../prompts/to-ten.md', import.meta.url), 'utf8')}`
    assert.equal(small.system, review)
    assert.equal(large.system, `${review}\n${readFileSync(new URL('../prompts/review-large.md', import.meta.url), 'utf8')}`)
    assert.equal(sentOf(small.prompt).scouts, undefined)
  })
})
