import { hashLines, indexLines, splitLines, type LineSlice } from '#shared/review/lines.ts'
import type { Review, ReviewComparison, ReviewFileContents, ReviewNode, ReviewObservation } from '#shared/review/types.ts'
import type { Threshold } from './javascript-observations.ts'
import { readExperiment } from '../../../packages/change-review/src/experiment.ts'

/** Bind a prediction to two separate pieces of evidence, not to two lines picked by position.
 * This reads only the supplied diff. Never open a path suggested by the model or fault in a Git blob. */
export function citedPrediction(review: Pick<Review, 'nodes' | 'files'>, files: readonly ReviewFileContents[], raw: unknown): ReviewComparison | undefined {
  const proposal = readExperiment(raw)
  if (!proposal) return
  const resolve = (side: 'deleted' | 'added', { path, line }: typeof proposal.head) => {
    const meta = review.files.find(f => (side === 'deleted' ? f.oldPath ?? f.path : f.path) === path)
    if (!meta || meta.binary || meta.summarized || meta.status === 'unchanged') return
    const source = files.find(f => f.fileId === meta.id)
    if (!source || source.binary || source.path !== meta.path || source.oldPath !== meta.oldPath) return
    const body = side === 'deleted' ? source.base : source.head
    if (!body || body.length > 180_000) return
    for (const node of review.nodes) {
      if ((node.kind !== 'code' && node.kind !== 'file') || node.change === 'unchanged') continue
      const range = node.anchors.find(a => a.fileId === meta.id && a.side === side && a.startLine <= line && line <= a.endLine)
      if (!range || node.anchors.some(a => a.fileId !== meta.id)) continue
      if (range.endLine - range.startLine > 500) return
      const read = indexLines(body)
      const text = read(line, line).trim()
      if (!text || hashLines(read, range.startLine, range.endLine) !== range.hash) return
      return { text, at: { node: node.id, line } }
    }
  }
  const base = resolve('deleted', proposal.base)
  const head = resolve('added', proposal.head)
  if (!base || !head || base.text === head.text) return
  return { kind: 'prediction', subject: proposal.question, choices: proposal.choices, why: proposal.why, base: base.at, head: head.at }
}

/** Compare the declared range only. An accepted version need not be installed, tested or safe. */
export function dependencyComparison(node: ReviewNode, file: ReviewFileContents): ReviewObservation | undefined {
  if (node.anchors.length !== 2 || !node.anchors.every(a => a.fileId === file.fileId && a.startLine === a.endLine)) return
  const read = (side: 'deleted' | 'added') => {
    const anchor = node.anchors.find(a => a.side === side)
    const body = side === 'deleted' ? file.base : file.head
    if (!anchor || !body || body.length > 64_000 || body.includes('\\u')) return
    const { startLine: line } = anchor
    const at = indexLines(body)
    if (hashLines(at, line, line) !== anchor.hash) return
    const found = at(line, line).trim().match(/^"((?:@[\w.-]+\/)?[\w.-]{1,80})"\s*:\s*"([~^]?(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2})",?$/)
    if (!found) return
    const name = found[1]!, range = found[2]!
    if (body.split('"' + name + '"').length !== 2) return
    try {
      const manifest = JSON.parse(body)
      const section = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].find(
        key => manifest?.[key]?.[name] === range && body.split('"' + key + '"').length === 2)
      if (section) return { name, range, line, section, floor: range.replace(/^[~^]/, '') }
    } catch { /* Not a plain JSON manifest. */ }
  }
  const prior = read('deleted'), now = read('added')
  if (!prior || !now || prior.name !== now.name || prior.section !== now.section || prior.range === now.range) return
  const inputs = new Set([prior.floor, now.floor])
  for (const floor of [...inputs]) {
    const [major, minor, patch] = floor.split('.').map(Number)
    inputs.add(`${major}.${minor}.${patch! + 1}`)
    inputs.add(`${major}.${minor! + 1}.0`)
  }
  // The desktop host runs Bun. Other readers can show the diff without a range evaluator.
  const semver = (globalThis as { Bun?: { semver?: { satisfies(v: string, range: string): boolean } } }).Bun?.semver
  if (!semver) return
  const accepts = (version: string, range: string) => semver.satisfies(version, range) ? 'Allowed' : 'Excluded'
  const rows = [...inputs].map(input => ({ input, before: accepts(input, prior.range), after: accepts(input, now.range) }))
  const changed = rows.filter(c => c.before !== c.after)
  if (!changed.length) return
  const subject = now.name
  const why = `The manifest changes ${subject} from ${prior.range} to ${now.range}. This checks the declared range, not the version installed.`
  const choices = [changed[0]!, ...rows.filter(c => c !== changed[0] && (c.input === prior.floor || c.input === now.floor))]
  const control = rows.find(c => c.before === c.after)
  if (control && !choices.includes(control) && choices.length < 3) choices.push(control)
  const witness = changed[0]!
  const summary = `The manifest ${witness.after === 'Allowed' ? 'now allows' : 'no longer allows'} ${subject} ${witness.input}. This does not tell us which version is installed.`
  return { node: node.id, line: now.line, side: 'added', text: why, comparison: { kind: 'rule', subject, why, summary,
    prompt: `Which versions of ${subject} does the manifest allow?`, choices,
    base: { node: node.id, line: prior.line }, head: { node: node.id, line: now.line } } }
}

/** Evaluate a single comparison on integer inputs, not the function or its callers. */
export function thresholdComparison(pair: { fact: ReviewObservation; rule: Threshold }[]): ReviewComparison | undefined {
  if (pair.length !== 2) return
  const prior = pair.find(p => p.fact.side === 'deleted')
  const now = pair.find(p => p.fact.side === 'added')
  if (!prior || !now || prior.rule.name !== now.rule.name) return
  const subject = prior.rule.name
  const value = (n: number, { op, limit }: Threshold) => {
    const yes = op === '<' ? n < limit : op === '>' ? n > limit : op === '<=' ? n <= limit : n >= limit
    return yes ? 'True' : 'False'
  }
  const inputs = [prior.rule.limit, now.rule.limit].flatMap(n => [n, n - 1, n + 1])
  const choices = [...new Set(inputs)].map(n => ({ input: String(n), before: value(n, prior.rule), after: value(n, now.rule) }))
  const changed = choices.find(c => c.before !== c.after)
  if (!changed) return
  const controls = choices.filter(c => c.before === c.after)
  const cite = ({ node, line }: ReviewObservation) => ({ node, line })
  return { kind: 'rule', subject, choices: [changed, ...controls, ...choices.filter(c => c !== changed && c.before !== c.after)].slice(0, 3),
    summary: `With ${subject} set to ${changed.input}, the old condition is ${changed.before.toLowerCase()}. The new one is ${changed.after.toLowerCase()}.`,
    why: `The comparison changed from ${subject} ${prior.rule.op} ${prior.rule.limit} to ${subject} ${now.rule.op} ${now.rule.limit}.`,
    base: cite(prior.fact), head: cite(now.fact) }
}

/** Keep typed values distinct. This deliberately isn't a general expression evaluator. */
function booleanLiteral(raw: string) {
  if (raw === 'true' || raw === 'false') return raw === 'true'
  return raw.match(/^(['"])(true|false|1|0)\1$/)?.[2]
}

function members(raw: string) {
  const values = raw.split(', ').map(booleanLiteral)
  return values.length <= 8 && !values.includes(undefined) ? new Set(values) : null
}

type Located = { fact: ReviewObservation; file: ReviewFileContents; read: LineSlice; line: string }

/** Compare only literal membership on a supplied non-null value. Never infer a page result,
 * a default, or an access decision from a predicate. Both list definitions and uses must be
 * observations that survived anchor verification. */
export function attachSettingComparisons(rows: ReviewObservation[], nodes: readonly ReviewNode[], files: ReadonlyMap<string, ReviewFileContents>, indexes: ReadonlyMap<string, LineSlice>) {
  if (!rows.some(row => row.question?.quoted)) return
  const byId = new Map(nodes.map(node => [node.id, node]))
  const evidence: Located[] = []
  for (const fact of rows) {
    const node = byId.get(fact.node)
    const id = node?.anchors[0]?.fileId
    if (!id || !node || node.anchors.some(a => a.fileId !== id)) continue
    const file = files.get(id), read = indexes.get(`${fact.side}:${id}`)
    if (file && read && file.path.endsWith('.rb')) evidence.push({ fact, file, read, line: read(fact.line, fact.line).trim() })
  }
  // Same page, same field, same case. Keep an expectation only for the value that test actually sets.
  const inputs = evidence.flatMap(({ fact, read, line }) => {
    if (fact.side !== 'added' || !fact.question) return []
    const update = line.match(/^@?([a-z]\w*)\.update!\(([a-z]\w*): (\S+)\)$/)
    if (!update) return []
    const value = booleanLiteral(update[3]!)
    if (value === undefined) return []
    const [get, , assert] = splitLines(read(fact.line + 1, fact.line + 6)).map(s => s.trim()).filter(Boolean)
    const check = assert?.match(/text: @?\w+\.(\w+)(, count: 0)?$/)
    if (!check) return []
    return [{ fact, value, record: update[1]!, key: update[2]!, get, field: check[1]!, present: !check[2] }]
  })
  if (!inputs.length) return
  // Only small, ordinary declarations. Reject competing modules, reassignments and unsupported flows.
  const older = evidence.filter(e => e.fact.side === 'deleted' && e.line.startsWith('[') && e.line.endsWith('.include?(value)'))
  const lists = evidence.filter(e => e.fact.side === 'added' && /^[A-Z]\w* = \[/.test(e.line))
  if (!older.length || !lists.length || inputs.length > 12 || older.length > 12 || lists.length > 12) return
  for (const input of inputs) {
    if (typeof input.value !== 'string') continue
    const owner = input.record.split('_').map(s => s.charAt(0).toUpperCase() + s.slice(1)).join('')
    const hasOwner = new RegExp(`^class ${owner}\\s*$`, 'm')
    const key = new RegExp(`^\\s*${input.key}: (true|false),?\\s*$`, 'm')
    const matches = older.filter(({ file }) => file.base && file.head && file.base.length <= 32_000 && file.head.length <= 32_000 &&
      hasOwner.test(file.base) && hasOwner.test(file.head) && key.test(file.base) && key.test(file.head))
    const old = matches[0]
    if (!old || matches.length !== 1) continue
    const current = old.file.head!.split(/\r?\n/).map(s => s.trim())
    const calls = current.filter(s => /^stores_settings\b/.test(s))
    const defaults = calls.length === 1 && calls[0]!.match(/^stores_settings ([A-Z_]+)(?:,|$)/)?.[1]
    if (!defaults || new RegExp(`^\\s*def (?:self\\.)?${input.key}\\b`, 'm').test(old.file.head!)) continue
    const start = current.indexOf(`${defaults} = {`)
    const end = current.indexOf('}.freeze', start + 1)
    if (start < 0 || end < 0 || current.slice(start + 1, end).filter(line => key.test(line)).length !== 1) continue
    const at = old.fact.line
    const context = old.read(Math.max(1, at - 3), at + 1).split(/\r?\n/).map(s => s.trim()).join('\n')
    if (!/define_method "#\{setting\}\?" do\nvalue = send\(setting\)\n(?:value = \w+\.fetch\(setting\) if value\.nil\? && \w+\.include\?\(setting\)\n)?\[.+\]\.include\?\(value\)\nend$/.test(context)) continue
    const before = members(old.line.slice(1, old.line.indexOf(']')))
    if (!before) continue
    const newer = lists.flatMap(site => {
      const declaration = site.line.match(/^([A-Z][A-Z_]*) = \[([^\]]+)\]\.freeze$/)
      const module = site.file.head?.match(/^module (\w+)\s*$/m)?.[1]
      if (!declaration || !module || !site.file.head || site.file.head.length > 32_000) return []
      if (!current.includes(`include ${module}`)) return []
      const name = declaration[1]!, body = site.file.head
      if (!/\bdef stores_settings\(defaults[,)]/.test(body) || body.split(`${name} =`).length !== 2) return []
      const use = evidence.filter(e => e.file === site.file && e.fact.side === 'added' && e.line === `${name}.include?(value)`)
      const loc = use[0]?.fact.line
      if (!loc || use.length !== 1) return []
      const block = site.read(Math.max(1, loc - 3), loc + 2).split(/\r?\n/).map(s => s.trim()).join('\n')
      if (!/define_method\(key\) do\nvalue = settings\.fetch\(key, default\)\n(?:value = default if value\.nil\? && \w+\n)?[A-Z_]+\.include\?\(value\)\nend\nalias_method "#\{key\}\?", key$/.test(block)) return []
      const after = members(declaration[2]!)
      return after ? [{ site, after }] : []
    })
    const result = newer[0]
    if (!result || newer.length !== 1 || before.has(input.value) === result.after.has(input.value)) continue
    const related = inputs.filter(row => row.fact.node === input.fact.node && row.key === input.key && row.record === input.record && row.field === input.field && row.get === input.get)
    if (new Set(related.map(row => row.value)).size !== related.length) continue
    const choices = [...new Set([input.value, true, false, ...related.map(row => row.value)])].map(value => {
      const expected = related.find(row => row.value === value)
      return { input: JSON.stringify(value), before: before.has(value) ? 'On' : 'Off', after: result.after.has(value) ? 'On' : 'Off',
        ...(expected ? { expectation: `${input.field.replaceAll('_', ' ')} ${expected.present ? 'present' : 'absent'}` } : {}) }
    })
    const subject = input.key.replaceAll('_', ' ')
    const page = input.get?.match(/^get ([a-z][a-z_]*)_path\(/)?.[1]?.replaceAll('_', ' ')
    if (!page) continue
    const field = `${input.record.replaceAll('_', ' ')}’s ${input.field.replaceAll('_', ' ')}`
    const expectation = `The ${page} test expects the ${field} to ${input.present ? 'appear' : 'be hidden'}.`
    input.fact.comparison = { kind: 'rule', subject, choices, prompt: `Saved value for “${subject}”`, expectation,
      why: `The old check accepts ${[...before].map(v => JSON.stringify(v)).join(', ')}. The new check accepts ${[...result.after].map(v => JSON.stringify(v)).join(', ')}.`,
      base: { node: old.fact.node, line: old.fact.line }, head: { node: result.site.fact.node, line: result.site.fact.line } }
  }
}
