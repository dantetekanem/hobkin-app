/** A project index, not a second copy of its history. Only keys, closed categories and commit IDs survive.
 * The host owns project isolation and decision receipts. The engine sees observations, never votes. */
import { createHash } from 'node:crypto'
import { isFullHeadSha } from './property-evidence.ts'
import type { Effect, Exposure, NodeTest, ReviewNode, Undo } from './types.ts'

export type LearningNode = Pick<ReviewNode, 'id' | 'kind' | 'change' | 'path' | 'symbol' | 'facts' | 'runs_from' | 'tests'>
type Behaviour = { effect: Effect; exposure: Exposure; undo: Undo }
interface Part extends Behaviour {
  key: string
  origins: string[]
  tests: string[]
}
export interface ReviewSnapshot {
  version: 1
  base: string
  head: string
  parts: Part[]
}
export interface LessonCheck {
  node: string
  priorWitness?: 'modified' | 'removed'
  previously?: Partial<Behaviour>
  origins?: 'matched' | 'not-confirmed'
  tests?: 'observed-again' | 'not-confirmed' | 'removed' | 'weakened' | 'failed'
}

const PARTS = 64
const LINKS = 8
const CHECKS = 8
const digest = (...parts: string[]) => createHash('sha256').update(JSON.stringify(parts)).digest('hex')
const testKey = (test: NodeTest) => digest(test.path, test.symbol ?? '')
const observed = (test: NodeTest) => test.at_head === 'passed' && test.shows === 'proves' && test.relation !== 'removed' && !test.weakened
const keys = (all: string[]) => [...new Set(all)].sort().slice(0, LINKS)
const originsOf = (node: LearningNode) => node.runs_from?.found === 'origins'
  ? node.runs_from.origins.filter(o => o.exact && o.by === 'scan').map(o =>
      digest(o.kind, o.symbol, o.label, ...o.chain.flatMap(step => [step.path, step.symbol])))
  : []

/** Lines and scan IDs move. Two definitions with the same identity cannot be distinguished safely. */
function uniqueParts(nodes: readonly LearningNode[], tests = false) {
  const unique = new Map<string, LearningNode | null>()
  for (const node of nodes) {
    if ((node.kind === 'test') !== tests || node.change === 'none' || !node.symbol || !node.path) continue
    const key = tests ? digest(node.path, node.symbol) : digest(node.path, node.kind, node.symbol)
    unique.set(key, unique.has(key) ? null : node)
  }
  return unique
}

export function captureReview({ base, head, nodes }: { base: string; head: string; nodes: readonly LearningNode[] }): ReviewSnapshot {
  const parts: Part[] = []
  for (const [key, node] of uniqueParts(nodes)) {
    if (!node || node.change === 'removed') continue
    const { effect, exposure, undo } = node.facts
    if (effect.value === 'text') continue
    parts.push({
      key, effect: effect.value, exposure: exposure.value, undo: undo.value,
      origins: keys(originsOf(node)), tests: keys((node.tests ?? []).filter(observed).map(testKey)),
    })
  }
  // Under the cap, prefer parts with a behavioural witness or an exact entry over a name alone.
  const weight = (p: Part) => Number(p.tests.length > 0) * 2 + Number(p.origins.length > 0)
  if (parts.length > PARTS) parts.sort((a, b) => weight(b) - weight(a))
  return { version: 1, base, head, parts: parts.slice(0, PARTS) }
}

const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)
const hash = (v: unknown): v is string => typeof v === 'string' && /^[a-f0-9]{64}$/.test(v)
const hashes = (v: unknown): v is string[] => Array.isArray(v) && v.length <= LINKS && v.every(hash)
const effect = (v: unknown): v is Effect => v === 'behaviour' || v === 'interface' || v === 'data' || v === 'load'
const exposure = (v: unknown): v is Exposure => v === 'nobody-yet' || v === 'subset' || v === 'everyone' || v === 'at-load' || v === 'not-established'
const undo = (v: unknown): v is Undo => v === 'flag' || v === 'flag-with-residue' || v === 'rollback' || v === 'none'

/** Rebuild, don't spread: arbitrary fields in local JSON must never become prompt content. */
export function readSnapshot(value: unknown): ReviewSnapshot | null {
  if (!record(value) || value.version !== 1 || !isFullHeadSha(value.base) || !isFullHeadSha(value.head) ||
      value.head === value.base || !Array.isArray(value.parts) || value.parts.length > PARTS) return null
  const parts: Part[] = []
  for (const p of value.parts) {
    if (!record(p) || !hash(p.key) || !hashes(p.origins) || !hashes(p.tests) || !effect(p.effect) || !exposure(p.exposure) || !undo(p.undo)) return null
    parts.push({ key: p.key, effect: p.effect, exposure: p.exposure, undo: p.undo, origins: p.origins, tests: p.tests })
  }
  return { version: 1, base: value.base, head: value.head, parts }
}

function recheckTests(previous: string[], tests: readonly NodeTest[]): LessonCheck['tests'] {
  if (!previous.length) return undefined
  const wanted = new Set(previous)
  const matched = tests.filter(test => wanted.has(testKey(test)))
  if (matched.some(t => t.at_head === 'failed')) return 'failed'
  if (matched.some(t => t.relation === 'removed')) return 'removed'
  if (matched.some(t => t.weakened)) return 'weakened'
  for (const test of matched) if (observed(test)) wanted.delete(testKey(test))
  return wanted.size ? 'not-confirmed' : 'observed-again'
}

/** Newest observation per identity wins. No previous text, commit or decision reaches the reviewer.
 * Missing evidence means not observed, never that a call or a test has gone away. */
export function checkLessons(history: readonly ReviewSnapshot[], head: string, nodes: readonly LearningNode[]): LessonCheck[] {
  if (!history.length || !isFullHeadSha(head)) return []
  const current = uniqueParts(nodes)
  const witnesses = uniqueParts(nodes, true)
  const seen = new Set<string>()
  const checks: LessonCheck[] = []
  for (const snapshot of history) {
    if (snapshot.head === head) continue
    for (const previous of snapshot.parts) {
      if (seen.has(previous.key)) continue
      seen.add(previous.key)
      // A change to a named test can affect a contract outside this diff. A file-level receipt
      // does not identify an individual case, so it never matches a named test here.
      for (const key of previous.tests) {
        const witness = witnesses.get(key)
        if (witness?.change === 'removed' || witness?.change === 'modified') {
          checks.push({ node: witness.id, priorWitness: witness.change })
          witnesses.delete(key)
        }
      }
      const part = current.get(previous.key)
      if (!part) continue
      const { effect, exposure, undo } = part.facts
      const previously: Partial<Behaviour> = {}
      if (previous.effect !== effect.value) previously.effect = previous.effect
      if (previous.exposure !== exposure.value) previously.exposure = previous.exposure
      if (previous.undo !== undo.value) previously.undo = previous.undo
      const check: LessonCheck = { node: part.id }
      if (Object.keys(previously).length) check.previously = previously
      if (previous.origins.length) {
        const now = new Set(originsOf(part))
        check.origins = previous.origins.every(key => now.has(key)) ? 'matched' : 'not-confirmed'
      }
      const tests = recheckTests(previous.tests, part.tests ?? [])
      if (tests) check.tests = tests
      if (tests || check.origins || check.previously) checks.push(check)
    }
  }
  const priority = (c: LessonCheck) => Number(!!c.previously) + Number(!!c.priorWitness) + Number(c.origins === 'not-confirmed') + 2 * Number(!!c.tests && c.tests !== 'observed-again')
  return checks.sort((a, b) => priority(b) - priority(a)).slice(0, CHECKS)
}
