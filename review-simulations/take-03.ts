import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import type { Case, Receipt } from './case.ts'
import type { Analysis, Review, Take } from './run.ts'

const pkg = 'packages/change-review/'
const model = `${pkg}src/model.ts`
const test = `${pkg}test/to-ten.test.ts`
const spec = '_specs/088-review-lanes-and-path-to-ten/spec.md'

type Point = { path: string; line: number }
const address = ({path, line}: Point) => `${path}:${line}`

// An independent ruler: exclude context and removed lines. Check both coordinates and text.
function borders(input: Case) {
  const patch = execFileSync('git', ['diff', '--no-ext-diff', '--no-textconv', '--unified=0', input.base, input.head],
    { cwd: input.here, encoding: 'utf8', timeout: 10000 })
  const edits: Point[] = []
  const edges = new Map<string, Point>()
  const ranges = []
  for (const file of patch.split(/^diff --git /m).slice(1)) {
    const path = file.match(/^\+\+\+ b\/(.+)$/m)?.[1]
    assert.ok(path && path.startsWith(pkg))
    const text = input.source(path.slice(pkg.length)).split('\n')
    if (text.at(-1) === '') text.pop()
    const added: string[] = []
    for (const match of file.matchAll(/^@@ -[\d,]+ \+(\d+)(?:,(\d+))? @@/gm)) {
      const start = Number(match[1]), end = start + Number(match[2] ?? 1) - 1
      if (end < start) continue
      ranges.push({path, start, end})
      for (let line = start; line <= end; line++) {
        const content = text[line - 1]
        assert.notEqual(content, undefined)
        added.push(`+${content}`)
        edits.push({path, line})
      }
      for (const line of [start - 1, end + 1]) {
        if (line > 0 && line <= text.length) edges.set(`${path}:${line}`, {path, line})
      }
    }
    assert.deepEqual(added, file.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++ ')))
  }
  for (const point of edits) edges.delete(address(point))
  assert.equal(edits.length, input.diff.split('\n').filter(l => l.startsWith('+') && !l.startsWith('+++ ')).length)
  assert.ok(edges.size && edits.length)
  return { ranges, edits, neighbors: [...edges.values()] }
}

function trace(input: Case) {
  function find(file: string, pattern: RegExp) {
    const source = file === spec ? readFileSync(join(input.here, file), 'utf8') : input.source(file.slice(pkg.length))
    const hits = source.split('\n').flatMap((text, i) => pattern.test(text) ? [{ file, line: i + 1, text: text.trim() }] : [])
    const [hit] = hits
    assert.ok(hit && hits.length === 1, String(pattern))
    return hit
  }
  const pipeline = `${pkg}src/pipeline.ts`
  const rule = find(spec, /a line of a changed file at head/)
  const gate = find(model, /place !== 'project' && !locations.has\(place\)/)
  const lines = find(model, /needsOf\(found.needs, problems, new Set\(known.nodes.flatMap.*node.id.*node.changed_lines.*node.path/)
  const events = find(model, /events: eventsOf\(found.events,.*addedNodes/)
  const signature = find(model, /known: .*path\?: string; changed_lines\?: readonly number/)
  const read = find(pipeline, /const answer = readReviewAnswer\(text, \{ nodes: applied.nodes/)
  const validate = find(pipeline, /\? addedParts\(answer.map/)
  assert.ok(read.line < validate.line)
  return {rule, gate, lines, events, signature, read, validate}
}

type Known = Parameters<Case['model']['readReviewAnswer']>[1]['nodes']
type Trial = { at: string; kept: boolean; problems: string[] }
const count = (rows: Trial[]) => rows.filter(r => r.kept).length

async function probe(input: Case): Promise<Receipt[]> {
  const {nodes, runs = []} = input.graph
  const reader = nodes.find(n => n.symbol === 'readReviewAnswer')
  assert.ok(reader)
  const results = runs.filter(r => r.tests.includes(test) && (!r.node || r.node === reader.id))
    .map(r => ({kind:r.kind, node:r.node, exit:r.exit_code, failed:r.failed, cases:r.cases?.filter(c => c.path === test)}))
  const baseline = results.filter(r => r.kind === 'baseline' && !r.node)
  assert.ok(baseline.length && baseline.every(r => r.exit === 0))
  const reverts = results.filter(r => r.kind === 'revert')
  const confirmations = results.filter(r => r.kind === 'baseline' && r.node === reader.id && r.exit === 0)
  const location = baseline.flatMap(r => r.cases ?? []).find(c => c.name.includes('a node or a changed line'))
  assert.ok(location?.line && location.status === 'passed')
  assert.ok(reverts.some(r => r.cases?.some(c => c.name === location.name && c.status === 'failed')))
  assert.ok(confirmations.some(r => r.cases?.some(c => c.name === location.name && c.status === 'passed')))
  const site = trace(input)
  const {ranges, edits, neighbors} = borders(input)
  const mapped = new Set(nodes.flatMap(n => n.changed_lines.map(line => address({path:n.path, line}))))
  const ids = nodes.map(n => n.id)
  const fakes = ['n999', 'aCart', `${pkg}src/nonexistent.ts:1`]
  assert.ok(fakes.every(at => !ids.includes(at) && !mapped.has(at)))

  // One point in a fresh answer prevents the five-item limit or gain budget deciding a location.
  function tryAt(at: string, known: Known = nodes, extra: object = {}) {
    const item = {at, do:'Add a boundary test.', why:'Catch off-by-one errors.', effort:'small', gain:1}
    const needs = { kind:'bug-fix', scores:{ coverage:{score:9, evidence:'One boundary is untested.', items:[item]} } }
    const answer = input.model.readReviewAnswer(JSON.stringify({events:[], ...extra, needs}), {nodes:known, units:[], claims:[]})
    const score = answer.needs?.scores.coverage
    assert.equal(score?.score, 9)
    const kept = Boolean(score?.items?.length)
    assert.deepEqual(score?.items?.map(i => i.at) ?? [], kept ? [at] : [])
    assert.deepEqual(answer.problems, kept ? [] : ['needs.scores.coverage.items[0]: location is not in the review; dropped'])
    return {row:{at, kept, problems:answer.problems}, answer}
  }
  const real = ids.map(id => tryAt(id).row)
  const project = tryAt('project').row
  const invented = fakes.map(at => tryAt(at).row)
  assert.equal(count(real), ids.length)
  assert.ok(project.kept && count(invented) === 0)
  const matrix = (points: Point[]) => points.map(p => ({ ...tryAt(address(p)).row, mapped:mapped.has(address(p)) }))
  const changed = matrix(edits), adjacent = matrix(neighbors)
  const border = edits.find(p => p.path === model && p.line === site.lines.line)
  assert.ok(border && changed.some(r => r.at === address(border) && r.kept))
  const next = adjacent.find(r => r.at === address({...border, line:border.line + 1}))
  assert.ok(next && !next.kept)

  // Use the test we saw run as an unmistakably real place, not just a blank or a comment.
  const point = edits.find(p => p.path === test && p.line === location.line)
  assert.ok(point && changed.some(r => r.at === address(point) && !r.kept && !r.mapped))
  const totals = {
    trials: real.length + 1 + invented.length + changed.length + adjacent.length,
    edits: changed.length, accepted: count(changed), neighbors: adjacent.length, adjacentKept: count(adjacent),
    offMap: changed.filter(r => !r.mapped).length,
    mapDisagreements: [...changed, ...adjacent].filter(r => r.kept !== r.mapped).length,
  }
  const proposal = {op:'add', id:'aCart', path:point.path, lines:[point.line, point.line], why:'A changed line outside the mapped parts.'}
  const event = {node:proposal.id, level:'mid', direction:'up', aspect:'behaviour', evidence:'An omitted boundary may alter the result of a review.'}
  const pending = tryAt(proposal.id, nodes, {map:[proposal], events:[event]})
  const answer = pending.answer
  assert.ok('map' in answer && Array.isArray(answer.map) && 'events' in answer && Array.isArray(answer.events))
  assert.deepEqual(answer.map, [{...proposal, side:'head'}])
  assert.deepEqual(answer.events.map(e => e.node), [proposal.id])
  const load = (name: string) => import(pathToFileURL(join(input.here, pkg, 'src', `${name}.ts`)).href)
  const {parsePatch}: {parsePatch: (patch:string) => unknown[]} = await load('git')
  const {addedParts}: {addedParts: (ops: unknown[], input: object) => {nodes: Known; problems:string[]}} = await load('reshape')
  const checked = addedParts(answer.map, {nodes, diffs:parsePatch(input.diff), scanned:[],
    source:(path:string) => path === point.path ? input.source(path.slice(pkg.length)) : null, runsInRequest:() => false})
  assert.deepEqual(checked.problems, [])
  const [added] = checked.nodes
  assert.ok(added && added.id === proposal.id)
  assert.deepEqual(added.changed_lines, [point.line])
  const verified = tryAt(added.id, [...nodes, added]).row
  assert.ok(verified.kept)

  // A distinct API boundary: both path and changed lines are optional for the exported reader.
  const phantom = `undefined:${border.line}`
  const complete = tryAt(phantom).row
  const noFile = nodes.map(n => n === reader ? {id:n.id, changed_lines:n.changed_lines} : n)
  const partial = tryAt(phantom, noFile).row
  assert.ok(!complete.kept && nodes.every(n => n.path && n.path !== 'undefined'))
  const order = site.read.line < site.validate.line ? 'before' : 'after'
  return [
    {kind:'runtime', label:'Focused test runs', ref:`${test}:${location.line}`, data:results,
      fact:`${baseline.length} local runs including the new location test passed. With the full reader’s change undone, that file failed in ${reverts.filter(r => r.failed.includes(test)).length} of ${reverts.length} runs; ${confirmations.length} passed after restoration.`},
    {kind:'static', label:'Address rule', ref:`${model}:${site.lines.line}; ${spec}:${site.rule.line}`, data:site,
      fact:`The plan allows a line in a changed file. The author checks existing parts, their edited lines and the project as a whole. That check comes ${order} the review verifies proposed parts.`},
    {kind:'static', label:'Independent boundaries', ref:`${model}:${border.line}`, data:{ranges, neighbors, mapped:[...mapped]},
      fact:`Git shows ${edits.length} new or replaced lines in ${ranges.length} stretches, with ${neighbors.length} distinct untouched neighbors. The review map lists ${changed.filter(r => r.mapped).length} of those edits.`},
    {kind:'runtime', label:'Place controls', ref:`${model}:${site.gate.line}`, data:{real, project, invented},
      fact:`The reader kept ${count(real)} of ${ids.length} real part names and ${Number(project.kept)} project suggestion. It flagged and removed ${invented.length-count(invented)} of ${invented.length} invented places.`},
    {kind:'runtime', label:'Line by line', ref:`${model}:${border.line}–${border.line+1}`, data:{changed, adjacent, totals},
      fact:`The reader kept ${totals.accepted} of ${totals.edits} edits and ${totals.adjacentKept} of ${totals.neighbors} untouched neighbors. It kept line ${border.line} of the reader, flagged the next line and also flagged the new location test on line ${point.line}.`},
    {kind:'runtime', label:'New part in one answer', ref:`${site.read.file}:${site.read.line}–${site.validate.line}`, data:{proposal, event:answer.events, pending:pending.row, checked:added, verified, kept:pending.row.kept},
      fact:`For a proposed part on test line ${point.line}, the reader took ${answer.events.length} risk note and ${Number(pending.row.kept)} score suggestions. The map checker approved the part. A separate read with that part supplied kept ${Number(verified.kept)} suggestion.`},
    {kind:'runtime', label:'Missing file name', ref:`${model}:${site.signature.line}–${site.lines.line}`, data:{complete, partial, kept:partial.kept},
      fact:`An invented file named “undefined” drew ${Number(complete.kept)} accepted suggestions on the real map. Omitting just one part’s file name let ${Number(partial.kept)} through for that name and an edited line number.`},
  ]
}

function review({run, receipts}: Analysis): Review {
  // This is a reading of the observed case, not a verdict to carry over to a different scan.
  assert.equal(run.head, 'bfcb4068b7c6c3a8bfda742b4d13bc9dfdaa0992')
  assert.equal(run.ci, 'unknown')
  assert.equal(run.formal, 0)
  assert.equal(run.local.failed, 0)
  assert.equal(run.coverage.truncated, false)
  const lines = receipts[4]?.data, addition = receipts[5]?.data, missing = receipts[6]?.data
  assert.ok(lines && typeof lines === 'object' && 'totals' in lines)
  assert.ok(addition && typeof addition === 'object' && 'kept' in addition && addition.kept === false)
  assert.ok(missing && typeof missing === 'object' && 'kept' in missing && missing.kept === true)
  const expected = {trials:90, edits:58, accepted:42, neighbors:20, adjacentKept:0, offMap:16, mapDisagreements:0}
  assert.deepEqual(lines.totals, expected)
  const {trials, edits, accepted, offMap} = lines.totals
  return {
    title: 'Where would you put this suggestion?',
    problem: 'A reviewer explains how to improve a score. Which places can an author actually find, and how should the review handle the rest?',
    plan: [
      {check:'Run the location test, undo the reader change and restore it.', judge:'Decide whether the test notices the change.'},
      {check:'Compare the author’s rule with every edited line and its nearest untouched neighbors.', judge:'Choose the places worth keeping before counting misses.'},
      {check:'Try one suggestion at a time, then vary what the review knows about the file.', judge:'Separate a deliberate limit from a lost suggestion or an invented address.'},
    ],
    scale: 'For 4 lines, try each edit and both sides. For 5,000+, compare all addresses mechanically, then replay both ends of each edited stretch and the first missed edit per file.',
    measure: `${trials-offMap} of ${trials} places matched my edited-line rule. The ${offMap} misses were real edits outside the map.`,
    verdict: 'Request a small revision',
    reason: `Only ${accepted} of ${edits} edits could carry suggestions. I’d keep every real edit, even the new test itself. Whether to include untouched lines is a separate decision.`,
    comment: 'Could you use the actual edits to recognize lines, even outside mapped parts? I’d approve once a test keeps a suggestion on the new location test, flags an invented file even when a file name is missing, and states the rule for neighboring lines.',
    nodes: [
      {id:'test', label:'Location test', receipt:0},
      {id:'rule', label:'Author’s rule', receipt:1},
      {id:'border', label:'Edges of the edits', receipt:2},
      {id:'names', label:'Real and invented places', receipt:3},
      {id:'lines', label:'Line choices', receipt:4},
      {id:'part', label:'A proposed part', receipt:5},
      {id:'file', label:'A missing file name', receipt:6},
    ],
    edges: [
      ['test','rule','exercises'], ['rule','border','compare with'], ['rule','names','try by name'],
      ['border','lines','try by line'], ['names','lines','control for'], ['lines','part','add a part'], ['lines','file','omit a name'],
    ],
    story: [
      {focus:'test', title:'Would the new test notice a change?', body:'Run the tests on this version, temporarily undo just the full answer reader’s edits, then put them back.', judgment:'Yes. The location test responds to this change. Its example supplies the map by hand, so it cannot tell us how complete a real map is.'},
      {focus:'rule', title:'What counts as a place?', body:'Imagine a reviewer pointing at a line beside an edit. Compare the written plan with how the author checks a suggestion.', judgment:'The author uses a narrower rule. I’d accept known parts, genuine edits and project-wide advice. I’d leave untouched neighbors out for now, as the new test does, and clarify the plan.'},
      {focus:'border', title:'How much of the change is on the map?', body:'Count new and replaced lines directly from the change, including tests and blank lines. Compare those addresses with the parts the review found.', judgment:`The map leaves out ${offMap} edits. A map of named parts is useful for navigation, but it is not a list of every line someone can point to.`},
      {focus:'lines', title:'Can you leave a suggestion on the test itself?', body:'Give each place a fresh answer with room for one suggestion. Try real parts, the project and invented places as controls, then edits and their neighbors.', judgment:'No. The controls behaved as expected and line choices followed the map exactly. Missing a real edit is a defect even under the narrower rule; rejecting its untouched neighbor is a policy choice.'},
      {focus:'part', title:'Could the reviewer add that place?', body:'In one answer, propose a new part for the test, mention a risk there and suggest an improvement. Then check the proposal and try again with the checked map.', judgment:'Not for a score in that answer. Waiting for verification is sensible. If new parts must work immediately, check suggestions after approval of the part, not against an unverified name.'},
      {focus:'file', title:'What if the file name is missing?', body:'Keep the line number and all other parts fixed. Compare the same invented address with and without one file name.', judgment:'The reader mistakes a missing name for a real one. That is a separate defect for callers supplying incomplete parts, not a failure I saw with the actual review map.'},
    ],
    defense: [
      ['Why not accept every line in the file?', 'That fits the wider plan, but the new test explicitly rejects an untouched neighbor. Agree on that choice first. Both readings include a newly added test.'],
      ['Are these lost comments?', 'No. These are controlled suggestions, including some on blank lines. A rejection is recorded and the score remains. We measured possible addresses, not how often reviewers would choose them.'],
    ],
    checks: {
      tests: `${run.local.passed} local runs across ${run.local.files.length} files passed. Undoing the reader change broke the location example. The trials test placement, not whether advice is useful or appears on screen.`,
      ci: 'No hosted result supplied. On timeout, rerun the required checks on this exact revision; keep their status unknown until they finish. Local tests are not a substitute.',
      formal: 'No TLA+ model check or TLAPS proof reported. This is a single decision about an address, not an evolving process. Use boundary tests instead.',
      design: 'Keep the map for part names. For lines, use the edits already read by the review instead of relying on which parts the scanner found. Require a file name.',
      release: 'This runs when reading review advice, not on every user action. Keep suggestions advisory, not a merge requirement. Resolve placement before relying on them for comments.',
      escape: 'Revert the suggestion reader and keep ordinary scores. Re-run affected reviews: reverting cannot recover suggestions already discarded.',
      perf: 'No speed claim or benchmark needed for this decision. Before expanding to every line in a large file, compare time and memory against checking line numbers within file bounds.',
      scope: 'Keep this first change to reading suggestions and its tests. Align it with the promised places; handle newly verified parts, retries and the comment screen separately.',
    },
  }
}

export default {probe, review} satisfies Take
