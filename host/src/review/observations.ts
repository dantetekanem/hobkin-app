/**
 * A narrow static reading, also available before an assessment or on an old saved graph. Use only the
 * anchored sides; don't fetch a checkout, copy source lines to prose or try to infer calls from names.
 * Match entire, simple statements. An unsupported construct is a gap, not permission to guess.
 */
import { hashLines, indexLines, splitLines } from '#shared/review/lines.ts'
import type { ReviewFile, ReviewFileContents, ReviewNode, ReviewObservation } from '#shared/review/types.ts'
import { javascriptObservations, type Threshold } from './javascript-observations.ts'
import { attachSettingComparisons, dependencyComparison, thresholdComparison } from './comparison.ts'

const SENSITIVE = /password|secret|token|credential|private[-_]?key|api[-_]?key|auth[-_]?key|cookie|bearer/i
const literal = /^(?:true|false|nil|["'](?:true|false|[01])["']|[01])$/
const code = (name: string) => `\`${name}\``
const words = (name: string) => name.replace(/^@/, '').replaceAll('_', ' ')
function valueName(value: string) {
  if (/^["']/.test(value)) return 'text “' + value.slice(1, -1) + '”'
  if (/^(true|false)$/.test(value)) return 'boolean ' + value
  return value === 'nil' ? 'nil' : 'number ' + value
}

/** Only connect a preference to a page when this example visits the same record
 * and checks one of its fields. Do not infer who viewed it, or that the test ran. */
function displayQuestion(record: string, key: string, value: string, field: string, between: string[]) {
  const [get, response, ...other] = between.filter(Boolean)
  const visit = get?.match(/^get ([a-z][a-z_]*)_path\((@?\w+)\)$/)
  if (!visit || other.length || response !== 'assert_response :success' || visit[2] !== record ||
      !field.startsWith(record + '.') || SENSITIVE.test(get!) || SENSITIVE.test(field)) return
  const saved = valueName(value).replace(/^text /, '')
  const text = `Does the ${words(visit[1]!)} show the ${words(record)}’s ${words(field.split('.')[1]!)} when “${words(key)}” is set to ${saved}?`
  return /^["']/.test(value) ? { text, quoted: value.slice(1, -1) } : { text }
}

/** Expectations stay inside one test. No inferred result, even if a suite passed. */
function expectation(line: string, next: string[], previous: string[]) {
  // Recognize a literal hash written to a record and a named assertion on a key after reloading it.
  // Preserve the helper name: the test states an expectation, not the value we know the helper returned.
  const assertion = line.match(/^(assert_\w+) (true|false|nil), (\w+), :(\w+)$/)
  if (assertion) {
    const inputs = previous.filter(s => s && !s.startsWith('assert_')).slice(-3)
    const hash = inputs[0]?.match(/^(\w+) = \{ ([\w:, ]+) \}$/)
    const write = inputs[1]?.match(/^(\w+)\.update_columns\((\w+): \1\.\2\.merge\((\w+)\)\)$/)
    if (hash && write && hash[1] === write[3] && write[1] === assertion[3] && inputs[2] === `${assertion[3]}.reload`) {
      const value = hash[2]!.split(', ').find(pair => pair.startsWith(`${assertion[4]}: `))?.split(': ')[1]
      if (value && literal.test(value)) return `${code(assertion[4]!)} = ${code(value)} → ${code(assertion[1]!)} expects ${code(assertion[2]!)}.`
    }
  }
  const update = line.match(/^(@?\w+)\.update!\((\w+): (\S+)\)$/)
  if (update && literal.test(update[3]!)) {
    const [, record, key, value] = update
    for (const [index, following] of next.entries()) {
      if (!following || /^(?:get [\w@()., :]+|assert_response :success)$/.test(following)) continue
      const select = following.match(/^assert_select ["'][.\w-]+["'], text: (@?\w+\.\w+)(, count: 0)?$/)
      if (select) {
        const result = select[2] ? 'absent' : 'present'
        const question = displayQuestion(record!, key!, value!, select[1]!, next.slice(0, index))
        return {
          text: `${code(key!)} = ${code(value!)} → expects ${code(select[1]!)} ${result} in the selection.`,
          plain: `“${words(key!)}” set to ${valueName(value!)}: ${words(select[1]!.split('.')[1]!)} ${result}.`,
          ...(question ? { question } : {}),
        }
      }
      break
    }
  }
  const check = line.match(/^(assert|refute) (@?\w+\.\w+\?\(@?\w+\))$/)
  if (check) {
    const permission = check[2]!.match(/^(@?\w+)\.can_(\w+)\?\((@?\w+)\)$/)
    const text = `Expects ${code(check[2]!)} to be ${check[1] === 'assert' ? 'truthy' : 'falsey'}.`
    return permission ? { text, plain: `The ${words(permission[1]!)} should ${check[1] === 'refute' ? 'not ' : ''}be able to ${words(permission[2]!)} the ${words(permission[3]!)}.` } : text
  }
  const removal = line.match(/^refute (\w+)\.update\((\w+): \1\.\2\.except\("(\w+)"\)\)$/)
  if (removal) return `An update removing ${code(removal[3]!)} is expected to be rejected.`
  const equal = line.match(/^assert_equal ("[a-z_]{1,16}"|true|false|nil|\d{1,5}), (@?\w+(?:\.\w+)+)$/)
  if (equal) {
    const empty = previous.at(-1)?.match(/^(\w+)\.update_columns\((\w+): \{\}\)$/)
    const field = equal[2]!.match(/^(\w+)\.reload\.(\w+)$/)
    const matched = empty && field && field[1] === empty[1]
    const prefix = matched ? `With empty ${code(empty[2]!)}, expects` : 'Expects'
    const text = `${prefix} ${code(equal[2]!)} to equal ${code(equal[1]!)}.`
    if (!matched) return text
    const plain = `With empty ${words(empty[2]!)}, the ${words(field[1]!)}’s “${words(field[2]!)}” value should be ${valueName(equal[1]!)}.`
    // Only an adjacent denial about the same record supports this contrast.
    // This is what the test requires, not a claim that it passed.
    const deny = next[0]?.match(/^refute (@?\w+)\.can_(\w+)\?\((\w+)\)$/)
    if (!deny || deny[3] !== field[1] || !equal[1]!.startsWith('"') || SENSITIVE.test(next[0]!)) return { text, plain }
    const contrast = `The test expects “${words(equal[1]!.slice(1, -1))}” when ${words(empty[2]!)} are empty. That alone must not let the ${words(deny[1]!)} ${words(deny[2]!)} the ${words(field[1]!)}.`
    return { text, plain, contrast }
  }
  const matrix = line.match(/^\{ true => \[([^\]]+)\], false => \[([^\]]+)\] \}\.each do \|[\w, ]+\|$/)
  if (matrix && matrix[1]!.split(', ').every(value => literal.test(value))) return `The true cases use ${code(matrix[1]!)}.`
  return null
}

function rubyRule(line: string, lines: string[], index: number) {
  const status = line.match(/^render json: (\w+), status: \1\[:(\w+)\] \? :(\w+) : :(\w+)$/)
  if (status) return `Response status depends on ${code(status[2]!)}: ${code(status[3]!)} if truthy, otherwise ${code(status[4]!)}.`
  const set = line.match(/^(?:(\w+) = )?\[([^\]]+)\](?:\.freeze|\.include\?\([\w()]+\))$/)
  if (set && set[2]!.split(', ').every(value => literal.test(value))) {
    const check = line.endsWith(')')
    const operation = check ? 'Membership test accepts' : set[1] ? code(set[1]) + ' contains' : 'The list contains'
    const name = check ? 'The check accepts' : set[1] ? 'The “' + words(set[1]).toLowerCase() + '” list contains' : 'The list contains'
    const values = new Intl.ListFormat('en', { type: check ? 'disjunction' : 'conjunction' }).format(set[2]!.split(', ').map(valueName))
    const entries = set[2]!.split(', ')
    const missingText = check && entries.find(value => /^(true|false)$/.test(value) &&
      !entries.some(item => item === `"${value}"` || item === `'${value}'`))
    const exclusion = missingText ? `, not text “${missingText}”` : ''
    return { text: `${operation} ${code(set[2]!)}.`, plain: `${name} ${values}${exclusion}.` }
  }
  const lookup = line.match(/^(?:\w+ = )?(\w+)\.fetch\((:?\w+), (\w+)\)$/)
  if (lookup) return {
    text: `A missing ${code(lookup[2]!)} gets ${code(lookup[3]!)}. At this lookup, false and nil are explicit values.`,
    plain: 'A missing key gets the default. An explicit false stays false.',
    contrast: 'A simpler fallback (`||`) would treat false as missing. If the default is on, it would switch a setting back on after someone turned it off.',
  }
  const fallback = line.match(/^(\w+) = (\w+) if \1\.nil\? && (\w+)$/)
  if (fallback) return `For nil, ${code(fallback[2]!)} replaces ${code(fallback[1]!)} only with ${code(fallback[3]!)} enabled.`
  const test = line.match(/^([A-Z][A-Z_]+)\.include\?\((\w+)\)$/)
  if (test) return `Checks whether ${code(test[2]!)} belongs to ${code(test[1]!)}.`
  const alias = line.match(/^alias_method "#\{(\w+)\}\?", \1$/)
  if (alias) return {
    text: 'The plain reader and the predicate (with ?) share one implementation.',
    contrast: 'Changing just the predicate would leave direct reads untouched. Sharing the reader also changes what callers without `?` receive.',
  }
  const named = line.match(/^alias (\w+\??) (\w+\??)$/)
  if (named) return `${code(named[1]!)} aliases ${code(named[2]!)}.`
  const dispatch = line.match(/^case (\w+\.\w+\??)$/)
  if (dispatch) {
    const [owner, property] = dispatch[1]!.split('.')
    return { text: `Branches on ${code(dispatch[1]!)}.`, plain: `The decision uses the ${words(owner!)}’s “${words(property!)}” value.` }
  }
  const read = line.match(/^(\w+)\[:(\w+)\]$/)
  if (read) return { text: `Reads ${code(read[2]!)} directly from ${code(read[1]!)}.`, plain: `Reads “${words(read[2]!)}” straight from ${words(read[1]!)}.` }
  const guard = line.match(/^return \{ (\w+): false \} unless (\w+)\.is_a\?\((\w+)\) && \2\.positive\?$/)
  if (guard) return `Returns ${code(guard[1]!)} false unless ${code(guard[2]!)} is a positive ${code(guard[3]!)}.`
  const next = line.match(/^next \{ (\w+): false \} unless (\w+\??) && ([\w.]+) >= (\w+)$/)
  if (next) return `The block exits with ${code(next[1]!)} false unless ${code(next[2]!)} is truthy and ${code(next[3]!)} is at least ${code(next[4]!)}.`
  const action = line.match(/^def (\w+[?!]?)$/)
  const call = lines[index + 1]?.match(/^(\w+!)$/)
  if (action && call) return `${code(action[1]!)} starts with ${code(call[1]!)}.`
  const lock = line.match(/^(\w+)\.with_lock\(requires_new: true\) do$/)
  if (lock) return {
    text: `Requests a new transaction and locks ${code(lock[1]!)}.`,
    contrast: `A check without a lock can go stale before the write. Concurrent updates to the same ${code(lock[1]!)} can now wait on each other. Measure lock waits under contention.`,
  }
  const update = line.match(/^(?:(\w+)\.)?update!\((\w+): ((?:self\.|\w+\.)?\2) ([+-]) (\w+)\)$/)
  if (update) {
    const effect = `writes ${code((update[1] ? update[1] + '.' : '') + update[2])} as ${code(update[3]!)} ${update[4] === '+' ? 'plus' : 'minus'} ${code(update[5]!)}`
    const branch = lines[index - 1]?.match(/^if ([\w.]+) > (\w+)$/)
    const other = lines[index + 2]?.match(/^(\w+!)$/)
    if (branch && lines[index + 1] === 'else' && other && lines[index + 3] === 'end') {
      return `If ${code(branch[1]!)} is greater than ${code(branch[2]!)}, ${effect}; otherwise calls ${code(other[1]!)}.`
    }
    return `W${effect.slice(1)}.`
  }
  const rescue = line.match(/^rescue ([\w:]+(?:, [\w:]+)*)$/)
  if (rescue) {
    const first = lines[index + 1]
    const reload = first?.match(/^(\w+)\.reload$/)
    const effect = reload ? `, reloading ${code(reload[1]!)}` : first === 'false' && lines[index + 2] === 'end' ? ` with ${code('false')}` : ''
    return `Handles ${code(rescue[1]!)}${effect}.`
  }
  return null
}

function rule(path: string, test: boolean, lines: string[], index: number) {
  const line = lines[index]!
  if (!line || line.length > 180 || SENSITIVE.test(line)) return null
  if (test) return expectation(line, lines.slice(index + 1, index + 7), lines.slice(Math.max(0, index - 12), index))
  if (path.endsWith('.rb')) return rubyRule(line, lines, index)
  if (path.endsWith('.rs')) {
    const some = line.match(/^if let Some\((\w+)\) = ([\w.]+)\(\) \{$/)
    const invoke = lines[index + 1]?.match(/^let _ = (\w+)\.(\w+)\(\);$/)
    if (some && invoke && invoke[1] === some[1]) return `Calls ${code(invoke[2]!)} only if ${code(some[2]!)} returns a value. The result is discarded.`
  }
  return null
}

/** Check literal boundaries from the file start: an anchor can begin inside a multiline example. */
function heredocLines(body: string) {
  const hidden = new Set<number>()
  const pending: string[] = []
  for (const [index, line] of splitLines(body).entries()) {
    if (pending.length) {
      hidden.add(index + 1)
      if (line.trim() === pending[0]) pending.shift()
    } else {
      for (const match of line.matchAll(/<<[-~]?["'`]?(\w+)/g)) pending.push(match[1]!)
    }
  }
  return hidden
}

/** Hard bounds on UTF-16 input length, spans and payload. This adds no git reads or model calls. */
export function observations(nodes: readonly ReviewNode[], files: readonly ReviewFileContents[], inventory?: readonly ReviewFile[]): ReviewObservation[] {
  if (!files.length) return []
  const large = files.length > 2000 || nodes.length > 8000
  if (large) {
    // Walk only metadata for an oversized capture. Keep the detailed files selected by
    // captureChange, even when they sort behind thousands of summary-only records.
    if (!inventory) return []
    const detailed = new Set<string>()
    for (const file of inventory) {
      if (file.status === 'unchanged' || file.summarized || file.binary) continue
      detailed.add(file.id)
      if (detailed.size > 2000) return []
    }
    if (!detailed.size) return []
    files = files.filter(file => detailed.has(file.fileId))
    const selected: ReviewNode[] = []
    for (const node of nodes) {
      if (node.change === 'unchanged' || !node.anchors.length || !detailed.has(node.anchors[0]!.fileId)) continue
      selected.push(node)
      if (selected.length === 8000) break
    }
    nodes = selected
  }
  const contents = new Map(files.map(file => [file.fileId, file]))
  const indexes = new Map<string, ReturnType<typeof indexLines>>()
  const ambiguous = new Set<string>()
  const hidden = new Map<string, Set<number>>()
  const parsed = new Map<string, ReturnType<typeof javascriptObservations>>()
  let parseBudget = 300_000
  const result: ReviewObservation[] = []
  let budget = 2_000_000
  let spans = 4000
  byNode: for (const node of nodes) {
    if (node.change === 'unchanged' || !['test', 'code', 'file'].includes(node.kind)) continue
    const first = node.anchors[0] && contents.get(node.anchors[0].fileId)
    if (node.kind === 'file' && first && !first.binary && /(?:^|\/)package\.json$/.test(first.path)) {
      if (result.length >= 160 || budget <= 0 || --spans < 0) return result
      budget -= (first.base?.length ?? 0) + (first.head?.length ?? 0)
      const dependency = dependencyComparison(node, first)
      if (dependency && !SENSITIVE.test(dependency.text)) result.push(dependency)
      continue
    }
    const candidates: ReviewObservation[] = []
    const thresholds: { fact: ReviewObservation; rule: Threshold }[] = []
    for (const anchor of node.anchors) {
      if (--spans < 0 || budget <= 0 || result.length >= 160) return result
      const file = contents.get(anchor.fileId)
      if (!file || file.binary || !/\.(?:rb|rs|[cm]?[jt]sx?)$/.test(file.path)) continue
      const { side, startLine, endLine } = anchor
      const body = side === 'added' ? file.head : file.base
      if (!body || body.length > 180_000 || endLine - startLine > 500) continue byNode
      const key = `${side}:${file.fileId}`
      let slice = indexes.get(key)
      if (ambiguous.has(key)) continue byNode
      if (!slice) {
        budget -= body.length
        if (file.path.endsWith('.rb') && body.includes('<<')) hidden.set(key, heredocLines(body))
        if ((file.path.endsWith('.rb') && /^=begin\b|^__END__$/m.test(body)) ||
          (file.path.endsWith('.rs') && /\/\*|\br#+"/.test(body))) {
          ambiguous.add(key)
          continue byNode
        }
        slice = indexLines(body)
        indexes.set(key, slice)
      }
      const text = slice(startLine, endLine)
      budget -= text.length
      if (text.length > 32_000 || hashLines(slice, startLine, endLine) !== anchor.hash) continue byNode
      if (/\.[cm]?[jt]sx?$/.test(file.path)) {
        if (node.kind === 'test' && node.status) continue
        if (!parsed.has(key) && body.length <= parseBudget) {
          parseBudget -= body.length
          parsed.set(key, javascriptObservations(body, file.path))
        }
        for (const { start, end, threshold, ...row } of parsed.get(key) ?? []) {
          if (start < startLine || end > endLine || SENSITIVE.test(row.text)) continue
          const fact = { node: node.id, side, ...row }
          if (threshold) thresholds.push({ fact, rule: threshold })
          else if (candidates.length < 24) candidates.push(fact)
        }
        continue
      }
      const skip = hidden.get(key)
      const lines = splitLines(text).map((line, index) => skip?.has(startLine + index) ? '#' : line.trim())
      for (let index = 0; index < lines.length && candidates.length < 24; index++) {
        const fact = rule(file.path, node.kind === 'test', lines, index)
        const reading = typeof fact === 'string' ? { text: fact } : fact
        if (reading && !SENSITIVE.test(reading.text)) candidates.push({ node: node.id, side, line: startLine + index, ...reading })
      }
    }
    if (thresholds.length && node.kind === 'code' && node.anchors.every(a => a.fileId === node.anchors[0]!.fileId)) {
      const comparison = thresholdComparison(thresholds)
      if (comparison) for (const { fact } of thresholds) {
        if (fact.side === 'added') fact.comparison = comparison
        candidates.push(fact)
      }
    }
    for (const fact of candidates) {
      if (result.length >= 160) return result
      if (!candidates.some(other => other.text === fact.text && other.side !== fact.side)) result.push(fact)
    }
  }
  // Cross-file binding needs the complete inventory of candidate declarations.
  if (!large) attachSettingComparisons(result, nodes, contents, indexes)
  return result
}
