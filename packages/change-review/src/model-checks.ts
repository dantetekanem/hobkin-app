/**
 * TLA+ model checks in a change review (050-tla-proofs): what TLC said at the reviewed head of each model the change
 * adds, edits or touches a file of, from the runs hobkin made itself. A check is evidence like a test that ran. A model
 * the diff adds or edits is shown holding by a check that holds; a failure at head alone does not establish merge impact. For a file a model
 * names in `\* models:`, the check is said in its level's reasons and never sets the level: a model is not a test of the
 * lines, so it lowers no break found in them.
 */
import { isModelFile } from './tla.ts'
import type { FloorExtras, ModelCheck, ModelChecker, ModelRequest, ReviewNode } from './types.ts'

const count = (value: number) => value.toLocaleString('en-US')
const fileOf = (spec: string) => spec.split('/').filter(Boolean).at(-1) ?? spec
const listed = (items: readonly string[]) => (items.length < 2 ? (items[0] ?? '') : `${items.slice(0, -1).join(', ')} and ${items.at(-1)}`)
const steps = (check: ModelCheck) => (check.steps ? ` in ${check.steps} ${check.steps === 1 ? 'step' : 'steps'}` : '')

/** A check that holds with every action run: only then is it evidence. */
export const holdsAsEvidence = (check: ModelCheck) => check.result === 'holds' && check.unfired.length === 0

/** Where a model this diff adds or edits stands at this commit, and its words. */
function modelOf(check: ModelCheck): NonNullable<FloorExtras['model']> {
  const file = fileOf(check.spec)
  if (check.result === 'violated') return { result: 'violated', said: `TLC checked ${file} at this commit: ${check.broken ?? 'a rule'} breaks${steps(check)}` }
  if (check.result === 'error') return { result: 'error', said: `TLC could not check ${file} at this commit${check.message ? `: ${check.message.replace(/\.$/, '')}` : ''}` }
  if (check.unfired.length) {
    const guards = check.unfired.length === 1 ? 'it guards' : 'they guard'
    return { result: 'unproven', said: `TLC checked ${file} at this commit: it held, but ${listed(check.unfired)} never ran, so nothing ${guards} was checked` }
  }
  const held = check.rules.filter((rule) => rule.held && rule.kind !== 'deadlock').map((rule) => rule.name)
  const rules = held.length ? `, and ${listed(held)} ${held.length === 1 ? 'holds' : 'hold'}` : ''
  return { result: 'holds', said: `TLC checked ${file} at this commit: it holds in ${count(check.states)} states${rules}` }
}

/** Keep completed evidence, retry errors, and never attribute an unfinished check to this commit. */
export async function checkMissingModels(
  pairs: readonly Pick<ModelRequest, 'spec' | 'cfg'>[], request: Omit<ModelRequest, 'spec' | 'cfg'>,
  checks: ModelCheck[], checkModel: ModelChecker, progress: (done: number, line: string) => void, problems: string[],
): Promise<void> {
  for (const [index, pair] of pairs.entries()) {
    if (request.signal?.aborted) return
    const previous = checks.findIndex((entry) => entry.spec === pair.spec)
    if (previous >= 0) {
      if (checks[previous]!.result !== 'error') continue
      checks.splice(previous, 1)
    }
    progress(index, `TLC is checking ${pair.spec}`)
    try {
      const check = await checkModel({ ...request, ...pair })
      if (check && check.spec !== pair.spec) throw Error('The checker returned a different model')
      if (check) checks.push(check)
      progress(index + 1, check ? `${modelOf(check).said} (run ${check.run})` : `${pair.spec} was not checked`)
    } catch (error) {
      const line = `TLC could not check ${pair.spec}: ${error instanceof Error ? error.message : String(error)}`
      problems.push(line)
      progress(index + 1, line)
    }
  }
}

/** What a check says of a file its model names: what the model showed, and what that does not show. */
function modeledWords(check: ModelCheck): string {
  const file = fileOf(check.spec)
  if (holdsAsEvidence(check)) {
    return `${file} models this file and holds in ${count(check.states)} states at this commit: that shows its rules keep in the model, not that these lines work, and it lowers no break found in them`
  }
  if (check.result === 'violated') return `${file} models this file, and TLC found ${check.broken ?? 'a rule'} broken${steps(check)} at this commit: merge impact is unknown without a base comparison and the consuming path`
  if (check.result === 'error') return `${file} models this file, and TLC could not check it at this commit`
  return `${file} models this file and held at this commit, but ${listed(check.unfired)} never ran, so it is no evidence`
}

const sentence = (text: string) => (/[.!?]$/.test(text) ? text : `${text}.`)

/**
 * Puts each check on the parts it speaks for: the model's own spec and config, and each file it names in `\* models:`.
 * A violation is also a finding on each file it models. A model or config no check speaks for is marked unchecked.
 * Changes the nodes in place.
 */
export function applyModelChecks(nodes: ReviewNode[], checks: readonly ModelCheck[], known: readonly string[] = []): void {
  const pathSet = new Set<string>(known)
  for (const node of nodes) pathSet.add(node.path)
  const ownByPath = new Map<string, ModelCheck>()
  const checksByModeledPath = new Map<string, ModelCheck[]>()
  for (const check of checks) {
    pathSet.add(check.spec)
    if (!ownByPath.has(check.spec)) ownByPath.set(check.spec, check)
    const cfg = check.spec.replace(/\.tla$/, '.cfg')
    if (!ownByPath.has(cfg)) ownByPath.set(cfg, check)
    for (const modelPath of new Set(check.models)) {
      const list = checksByModeledPath.get(modelPath)
      if (list) list.push(check)
      else checksByModeledPath.set(modelPath, [check])
    }
  }
  const modeledSentenceByCheck = new Map<ModelCheck, string>()
  const modeledSentence = (check: ModelCheck): string => {
    let cached = modeledSentenceByCheck.get(check)
    if (cached === undefined) {
      cached = sentence(modeledWords(check))
      modeledSentenceByCheck.set(check, cached)
    }
    return cached
  }
  for (const node of nodes) {
    const own = ownByPath.get(node.path)
    // A model or its config with no check at this commit, as for a pull request: it needs one that passes.
    if (!own && isModelFile(node.path, pathSet)) node.extras.model = { result: 'unchecked', said: 'Its model check was not run at this commit, and it needs to pass' }
    if (own) {
      node.extras.model = modelOf(own)
      // TLC, not a test, decides a model: a check that holds or breaks is its proof.
      if (own.result === 'violated' || holdsAsEvidence(own)) node.facts.proof = { value: 'not-applicable', evidence: `a TLA+ model, checked by TLC at this commit in hobkin's run ${own.run}` }
    }
    const candidates = checksByModeledPath.get(node.path)
    if (!candidates) continue
    const modeling = own ? candidates.filter((check) => check !== own) : candidates
    if (!modeling.length) continue
    const sentences = modeling.map(modeledSentence)
    node.extras.modeledBy = sentences.join(' ').replace(/\.$/, '')
    for (let i = 0; i < modeling.length; i += 1) {
      if (modeling[i]!.result === 'violated') {
        node.findings.push({ rule: 'model-violated', text: sentences[i]!, by: 'proof' })
      }
    }
  }
}

/** The holds a risky answer names, since a reader asks why a change is risky when its model holds. Null when none holds. */
export function heldModels(checks: readonly ModelCheck[]): string | null {
  const held = checks.filter(holdsAsEvidence)
  if (!held.length) return null
  const files = listed(held.map((check) => fileOf(check.spec)))
  const how = held.length === 1 ? `holds in ${count(held[0]!.states)} states` : 'hold'
  return `${files} ${how} at this commit, which lowers no break found in the code.`
}
