/** Evidence for a fresh review, and the only path from either model's answer to a postable draft. */
import { createHash } from 'node:crypto'
import { loadPrompt } from './config.ts'
import { reviewLocation } from './experiment.ts'
import { isRecord, jsonObjectIn } from './model.ts'
import type { FileDiff, Graph, ReviewSuggestion, RiskEvent } from './types.ts'

const MAX_DRAFTS = 8
const MAX_CANDIDATES = 64
type Range = Pick<Graph, 'base' | 'head'>
type Row = [ReviewSuggestion['side'] | 'context', number, string]

/** A rename still uses the diff's current path, even for lines on the left. */
function* rows(file: FileDiff, at?: { side: 'base' | 'head'; line: number }): Generator<Row> {
  for (const hunk of file.hunks) {
    if (at) {
      const start = at.side === 'base' ? hunk.oldStart : hunk.newStart
      if (at.line < start || at.line >= start + (at.side === 'base' ? hunk.oldLines : hunk.newLines)) continue
    }
    let before = hunk.oldStart, after = hunk.newStart
    for (const line of hunk.lines) {
      if (line.startsWith('+')) yield ['added', after++, line.slice(1)]
      else if (line.startsWith('-')) yield ['deleted', before++, line.slice(1)]
      else {
        before++
        yield ['context', after++, line.slice(1)]
      }
    }
  }
}

/** Keep whole facts, never a truncated JSON object. Meter JSON after escaping; reserve room for each kind of evidence. */
function take<T, U>(items: readonly T[], budget: number, project: (item: T) => U): U[] {
  const kept: U[] = []
  for (const item of items) {
    const value = project(item)
    budget -= JSON.stringify(value).length + 1
    if (budget < 0) break
    kept.push(value)
  }
  return kept
}

/** Deterministic selection for both the request and validation; even a lucky guess outside the packet does not count. */
function shownFiles(diffs: readonly FileDiff[]) {
  let cut = false
  const files = take(diffs, 26_000, file => {
    const lines: Row[] = []
    let room = Math.max(2_000, Math.floor(24_000 / diffs.length))
    for (const row of rows(file)) {
      if (row[2].length > 600) { cut = true; continue }
      room -= JSON.stringify(row).length + 1
      if (room < 0) { cut = true; break }
      lines.push(row)
    }
    return { path: file.path, lines }
  })
  return { files, cut: cut || files.length !== diffs.length }
}

export function independentRequest(graph: Graph, diffs: readonly FileDiff[]) {
  const { files, cut } = shownFiles(diffs)
  // Explicit allowlist: no author description, history, hints, floor, other reviews, scores or raw runner output.
  const parts = take(graph.nodes, 10_000, node => ({
    id: node.id, path: node.path, symbol: node.symbol, lines: node.lines, change: node.change,
    effect: node.facts.effect.value, proof: node.facts.proof.value, sensitive: node.sensitive,
    callers: node.callers, entries: node.entries.slice(0, 4), references: node.reference_sites,
    sites: node.callSites?.slice(0, 6).map(({ path, line, text, guards, resolution }) => ({ path, line, text: text?.slice(0, 300), guards: guards.slice(0, 2), resolution })),
    tests: node.tests?.slice(0, 6).map(({ path, relation, at_head, shows, weakened }) => ({ path, relation, at_head, shows, weakened })),
  }))
  const runs = take(graph.runs ?? [], 3_000, ({ kind, node, outcome, tests, failed, not_run, cases }) => ({
    kind, node, outcome, tests: tests.slice(0, 8), failed: failed.slice(0, 8), notRun: Boolean(not_run),
    cases: cases?.slice(0, 5).map(({ name, status }) => ({ name: name.slice(0, 160), status })),
  }))
  const models = take(graph.model_checks ?? [], 3_000, ({ spec, result, models, rules, unfired, broken }) => ({ spec, result, models, rules: rules.map(({ name, held }) => ({ name, held })), unfired, broken }))
  const properties = take(graph.property_checks ?? [], 1_000, ({ id, state }) => ({ id, state }))
  const checks = take(graph.hostedChecks?.checks ?? [], 1_000, ({ name, status, conclusion }) => ({ name, status, conclusion }))
  const links = take(graph.edges, 2_000, ({ from, to, relationship, resolution, line }) => ({ from, to, relationship, resolution, line }))
  const partial = cut || graph.coverage.truncated || parts.length !== graph.nodes.length || links.length !== graph.edges.length ||
    runs.length !== (graph.runs?.length ?? 0) || models.length !== (graph.model_checks?.length ?? 0) ||
    properties.length !== (graph.property_checks?.length ?? 0) || checks.length !== (graph.hostedChecks?.checks.length ?? 0)
  return { system: loadPrompt('independent.md'), prompt: JSON.stringify({ partial, files, parts, links, runs, models, properties, checks }) }
}

const unsafe = /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]|@\w|:\/\/|www\.|\]\s*\(|<\/?[a-z]+(?:\s|>)|```|^[/!]|…$/iu
const prose = (text: unknown, min: number, max: number): text is string =>
  typeof text === 'string' && text.length <= max && text.trim().length >= min && !unsafe.test(text) && !text.trim().endsWith('?') && /\p{L}/u.test(text)

/** Content identity, not authority: the host still requires an exact fresh range and the consumer checks the diff. */
function draft(range: Range, raw: unknown): ReviewSuggestion | undefined {
  if (!isRecord(raw)) return
  const place = reviewLocation(raw)
  const { level, side, text } = raw
  if (!place || (level !== 'mid' && level !== 'high') || (side !== 'added' && side !== 'deleted') || !prose(text, 33, 900)) return
  const id = createHash('sha256').update(JSON.stringify([range.base, range.head, place.path, place.line, side, level, text])).digest('hex').slice(0, 24)
  return { id, level, ...place, side, text }
}

function distinct(items: ReviewSuggestion[]): ReviewSuggestion[] {
  const seen = new Set<string>()
  const result: ReviewSuggestion[] = []
  for (const item of items.sort((a, b) => Number(b.level === 'high') - Number(a.level === 'high'))) {
    const anchor = `${item.path}:${item.side}:${item.line}`
    const text = item.text.toLowerCase().replace(/\s+/gu, ' ')
    if (seen.has(anchor) || seen.has(text)) continue
    seen.add(anchor)
    seen.add(text)
    result.push(item)
    if (result.length === MAX_DRAFTS) break
  }
  return result
}

/** Recheck persisted data; a stale range, changed location or edited text invalidates its identity. */
export function savedSuggestions(range: Range, value: unknown): ReviewSuggestion[] {
  if (!Array.isArray(value)) return []
  return distinct(value.slice(0, MAX_CANDIDATES).flatMap(raw => {
    const item = draft(range, raw)
    return item && item.id === raw.id ? [item] : []
  }))
}

/** Only accepted events with a real change witness can supply a draft. Never promote a rating or proof gap alone. */
export function reviewSuggestions(range: Range, diffs: readonly FileDiff[], answer: string | null, accepted: readonly RiskEvent[]): ReviewSuggestion[] {
  const checked: ReviewSuggestion[] = []
  function consider(raw: unknown, lines: Iterable<Row>): true | undefined {
    if (!isRecord(raw) || (raw.origin !== 'introduced' && raw.origin !== 'worsened') || raw.confidence === 'low') return
    const { impact, fix, quote } = raw
    if (!prose(impact, 20, 550) || !prose(fix, 12, 300) || typeof quote !== 'string' || quote.length > 600 || !/[\p{L}\p{N}]/u.test(quote)) return
    if (/^(?:nit(?:pick)?|style|cosmetic|minor)\b|^this needs more tests[.!]?$/i.test(impact.trim())) return
    if (/^(?:please )?(?:(?:add|write|run|improve) (?:more )?(?:tests?|coverage)|fix this)[.!]?$/i.test(fix.trim())) return
    const item = draft(range, { ...raw, text: `${impact.trim()} ${fix.trim()}`.replace(/\s+/gu, ' ') })
    if (!item) return
    for (const [side, line, text] of lines) {
      if (item.side !== side || item.line !== line) continue
      if (text.trim() !== quote.trim()) return
      checked.push(item)
      return true
    }
  }
  const raw = answer && answer.length <= 64_000 ? jsonObjectIn(answer, ['suggestions'])?.suggestions : null
  if (Array.isArray(raw) && raw.length) {
    const { files } = shownFiles(diffs)
    for (const candidate of raw.slice(0, MAX_CANDIDATES)) {
      const file = files.find(file => file.path === candidate?.path)
      if (file) consider(candidate, file.lines)
    }
  }
  for (const event of accepted) {
    if (!event.suggest || !event.grounding?.trigger || !['code-path', 'regression-test'].includes(event.grounding.kind)) continue
    const sites = event.grounding.trace?.filter(w => w.role === 'change') ?? []
    for (const site of sites.sort((a, b) => Number(b.side === 'head') - Number(a.side === 'head'))) {
      const file = diffs.find(file => file.path === site.path)
      if (!file) continue
      const match = consider({
        path: site.path, line: site.line, quote: site.quote, side: site.side === 'base' ? 'deleted' : 'added',
        origin: event.origin, level: event.level, confidence: event.confidence, impact: event.evidence, fix: event.suggest.text,
      }, rows(file, site))
      if (match) break
    }
    if (checked.length >= MAX_CANDIDATES * 2) break
  }
  return distinct(checked)
}
