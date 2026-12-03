import type { Floor, FloorInput, Level } from './types.ts'

const MISSING_PROOF = new Set(['none', 'mocked', 'unknown'])
const THROUGH_A_REQUEST = new Set(['lifecycle', 'lifecycle-observed'])

/** A row of the table: its number is data, and its reason is a plain sentence for the person deciding, with no rule name. */
const row = (rule: number, level: Level, why: string, extra: Partial<Floor> = {}): Floor => ({ level, rule, critical: false, why, ...extra })
const sentence = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/.test(text) ? '' : '.'}`

/**
 * The floor table of FOUNDATION section 5.1: the first row that matches decides. It reads only its input, so the same
 * four facts and extras always give the same level, and no model is involved.
 *
 * A level is the risk that the change breaks something. `high` is for a break that is shown, or an effect nothing undoes
 * for those it is known to run for. What no test showed, a changed contract nothing shows working, tests that ran only in
 * CI, and callers the scan did not finish listing are said, at `mid`: none is `high` on its own, because not having
 * checked is not a sign that it breaks.
 *
 * A TLA+ model's check (050-tla-proofs) decides only for the model itself. What TLC said of a model that names the
 * file, or of a model that is no evidence, is said after the row's reason, and never moves the level.
 */
export function floor(input: FloorInput): Floor {
  let decided = rowOf(input)
  if (input.model?.result === 'violated') {
    // The model's row already says what broke.
    const why = 'The check is at head only; merge impact is unknown until compared with base and its consumers.'
    if (decided.level === 'safe') decided = { ...decided, level: 'mid', rule: 11 }
    decided = { ...decided, why: `${decided.why} ${why}` }
  }
  // A model's own words are in its row; what models this file is said beside the row that decides.
  const told = [input.modeledBy].filter((said): said is string => Boolean(said))
  return told.length ? { ...decided, why: [decided.why, ...told.map(sentence)].join(' ') } : decided
}

/**
 * A TLA+ model or its config is a specification: nothing of it runs in production, so it is never high and never
 * critical. Its check decides: holding with every action run is safe; a broken rule is worth a look, and asks for a
 * fix before merging; a check that did not run or finish asks that it pass.
 */
function modelRow(model: NonNullable<FloorInput['model']>): Floor {
  if (model.result === 'holds') return row(2, 'safe', sentence(model.said))
  if (model.result === 'violated') {
    const text = `its model check fails (${model.said}): fix the model or the code it models before merging`
    return row(5, 'mid', `${sentence(model.said)} Its model check fails: fix the model or the code it models before merging.`, { finding: { rule: 'model-check-fails', text, by: 'floor' } })
  }
  const why = model.result === 'unchecked' ? sentence(model.said) : `${sentence(model.said)} It needs to pass before merging.`
  return row(5, 'mid', why, { finding: { rule: 'model-check-not-run', text: why.replace(/\.$/, ''), by: 'floor' } })
}

function rowOf(input: FloorInput): Floor {
  const { effect, proof, exposure, undo } = input
  const shown = THROUGH_A_REQUEST.has(proof)

  if (input.model) return modelRow(input.model)

  if (input.broken) return row(1, 'high', sentence(input.broken), { critical: true })
  if (input.unresolvedReference) return row(11, 'mid', sentence(input.unresolvedReference))
  if (input.context) return row(2, 'safe', 'Nothing in it changed: it is shown for context.')
  if (effect === 'text') return row(2, 'safe', 'Only comments, whitespace or translations changed.')
  if (input.unreferencedRemoval) return row(2, 'safe', 'Nothing that remains refers to what was removed.')
  if (input.bucketChecksPassed) return row(2, 'safe', 'The checks for this kind of change all passed.')
  if (input.isTest) return row(2, 'safe', 'A test: it is proof for the code it runs, and is read with that code.')
  if (input.typeOnly) return row(2, 'safe', 'Only a type: the compiler checks it, and it is gone before the code runs.')
  // Callers the scan did not finish listing say nothing of who runs it, so they are no reason for high.
  if (undo === 'none' && exposure !== 'nobody-yet' && exposure !== 'not-established') return row(3, 'high', 'Nothing undoes it, and no condition holds it back.')
  // Row 4 protects external/unresolved contracts and stored data, not an accounted-for internal call migration. A
  // contract nothing shows working is said, with what is missing, and worth a look: no break is named, so never high.
  const contractRisk = effect === 'data' || (effect === 'interface' && !input.compatibleInternalCallShape)
  if (contractRisk && (exposure === 'everyone' || exposure === 'at-load') && !input.additiveSchema) {
    const what = effect === 'data' ? 'data it writes, sends or keeps' : 'an interface other code uses'
    if (shown) return row(4, 'mid', `It changes ${what}, and a test goes through a request to it.`)
    const changes = `It changes ${what}, ${exposure === 'everyone' ? 'everyone runs it' : 'it takes effect at load'}`
    if (proof === 'ci-passed') return row(4, 'mid', `${changes}, and tests passed in CI at this commit; hobkin did not run them.`)
    if (proof === 'unknown') return row(4, 'mid', `${changes}, and its tests did not run here.`, { finding: { rule: 'tests-not-run', text: 'contract change, its tests did not run', by: 'floor' } })
    return row(4, 'mid', `${changes}, and no test goes through a request to it.`, { finding: { rule: 'contract-not-shown', text: 'contract change, not shown working', by: 'floor' } })
  }
  // Rows 5 and 6: what the tests did not show. Said, and worth a look; never high, since nothing here says it breaks.
  // Code outside a request is entered by calling it, so the rows below decide for it.
  if (MISSING_PROOF.has(proof) && input.runsInRequest !== false) {
    return row(5, 'mid', 'No test that ran shows these lines work.', { finding: { rule: 'not-shown-by-a-test', text: 'no test that ran shows the change', by: 'floor' } })
  }
  // Tests ran in CI and passed: no test is missing, but hobkin did not see what they reach.
  if (proof === 'ci-passed' && input.runsInRequest !== false) return row(5, 'mid', 'Tests passed in CI at this commit; hobkin did not run them, so which lines they reach is not shown.')
  if (proof === 'isolated' && input.runsInRequest !== false) {
    return row(6, 'mid', 'Tests that call it directly fail without the change. No test goes through a request to it.', {
      finding: { rule: 'direct-tests-only', text: 'direct tests fail without the change; no request test goes through it', by: 'floor' },
    })
  }
  if (undo === 'flag-with-residue') return row(7, 'mid', 'Turning the condition off leaves behind what it wrote.')
  if (effect === 'load' || input.additiveSchema) return row(8, 'mid', 'It takes effect at load, or adds to the schema.')
  // A test through a request shows it working whoever else calls it, so callers not all listed do not hold it back.
  if (effect === 'behaviour' && shown && (exposure === 'everyone' || exposure === 'subset' || exposure === 'not-established')) {
    const why = 'Tests fail without the change, and a test goes through a request to it.'
    if (proof === 'lifecycle-observed' || input.testChangedWithIt) return row(9, 'safe', why)
    return row(9, 'safe', why, { finding: { rule: 'behaviour-changed-no-test-changed', text: 'behaviour changed, no test changed with it', by: 'floor' } })
  }
  // Direct tests alone never reach safe, in a request or outside one, and neither do tests that ran only in CI.
  if (exposure === 'nobody-yet' && undo === 'flag' && input.conditionOnProven && input.offPathProven && proof !== 'isolated' && proof !== 'ci-passed') {
    return row(10, 'safe', 'It is behind a condition that is off, and tests run it both on and off.')
  }
  return row(11, 'mid', 'Nothing settles it either way, so it gets a look.')
}
