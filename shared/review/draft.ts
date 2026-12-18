/**
 * Passes 2 and 3 of preparing a review: what the host knows before any model is asked.
 * Units become nodes, and every node says in words what it is: a test names its test, what it covers and how it ran,
 * a helper the tests it serves, and code its most telling changed line. Pairing, certain references, what tests
 * import, the life cycle and changed dependencies become wires, and the spec becomes acceptance nodes. A node nothing
 * wires says why.
 */
import { isTranslation } from '../../packages/change-review/src/triage.ts'
import { diffSpecCriteria, parseSpec, type Spec, type SpecProof } from '../spec/parse.ts'
import { sideText, type Capture, type CapturedFile } from './capture.ts'
import type { ChangeRange } from './diff.ts'
import { hashLines, indexLines, splitLines, type LineSlice } from './lines.ts'
import { testPaths } from './flow.ts'
import { extensionOf, fileName, fileRole } from './paths.ts'
import { cleanProse, count, listed } from './prose.ts'
import { declaredSignature } from './signature.ts'
import { HOST_TEXT_LIMIT, NO_SPEC_NOTICE, PROSE_LIMIT, SIZE_LIMIT, TITLE_LIMIT, type EdgeKind, type NodeIO, type NodeStatus, type ReviewAnchor, type ReviewEdge, type ReviewFile, type ReviewNode, type ReviewPath } from './types.ts'
import { codeIdentifiers, findDeclaration, importCandidates, importPath, importSpecifiers, indexUnits, isTopStatement, mergeTestSupport, pairTests, prepareUnits, relativeImports, resolveImport, testCaseNear, testsThatUse, unitReferences, unitSource, unitSources, type Unit, type UnitRange, type UnitSource, type UnitSources } from './units.ts'
import { addVicinity, type Vicinity, type VicinityTest } from './vicinity.ts'

export interface PrepareInput {
  id: string
  change: { project: string; item: string; title: string; branch: string; risk?: string }
  capture: Capture
  /** The change's `spec.md` at head, or null when it has none. The original defaults to its captured base text. */
  spec: { path: string; text: string; original?: string } | null
  /** A file at head that is not part of the change: context the model found, or a test a Proof line names. */
  readHead(path: string): Promise<string | null>
  /** Observed results at the captured head, keyed `path › name`. A test without a result counts as not run. */
  results?: Readonly<Record<string, 'passed' | 'failed' | 'not-run' | 'proves-change'>>
  /** Explicit manual verification by criterion ID. An omitted candidate or outcome attests a pass at this head. */
  manualChecks?: Readonly<Record<string, { by: string; candidate?: string; note?: string; outcome?: 'passed' | 'failed' }>>
  /** The unchanged code around the change, from a call-graph scan, when one could run. */
  vicinity?: Vicinity
}

/** A connection the host saw by name but could not confirm. The model may propose it. */
export interface CandidateWire {
  from: string
  to: string
  kind: EdgeKind
}

export interface Draft {
  input: PrepareInput
  spec: Spec | null
  files: ReviewFile[]
  /** Nodes with their anchors and facts. Positions are set when the review is completed. */
  nodes: ReviewNode[]
  /** Wires the host derived. */
  edges: ReviewEdge[]
  candidates: CandidateWire[]
  notices: string[]
  /** Unchanged files at head the review points into, by path. */
  headFiles: Map<string, string>
}

export const edgeId = (kind: EdgeKind, from: string, to: string) => `${kind}:${from}>${to}`

export function anchorOf(text: string | LineSlice, range: UnitRange): ReviewAnchor {
  return { fileId: range.fileId, side: range.side, startLine: range.startLine, endLine: range.endLine, hash: hashLines(text, range.startLine, range.endLine) }
}

export const unchangedFile = (path: string): ReviewFile => ({ id: path, path, status: 'unchanged', binary: false, additions: 0, deletions: 0, summarized: false })

/** Which lines of the capture changed, for asking about one line at a time. */
function changedLookup(capture: Capture): (fileId: string, side: 'added' | 'deleted', line: number) => boolean {
  const changed = new Map<string, Set<number>>()
  for (const change of capture.changes) {
    const key = `${change.side}:${change.fileId}`
    if (!changed.has(key)) changed.set(key, new Set())
    for (let line = change.startLine; line <= change.endLine; line += 1) changed.get(key)!.add(line)
  }
  return (fileId, side, line) => changed.get(`${side}:${fileId}`)?.has(line) ?? false
}

/** A test's name in words: `def test_rounds_the_total` reads "rounds the total". */
export const testName = (symbol: string) => (/^test_\w/.test(symbol) ? symbol.slice('test_'.length).replace(/_+/g, ' ').trim() : symbol)

/** A line that says nothing on its own: blank, a bracket, a comment, an import. */
const SAYS_LITTLE = /^\s*(?:[{}()[\];,]*|end|\*\/|\/\*.*|\/\/.*|#.*|\*.*|(?:import|export)\s.*\bfrom\b.*|import\s.*|require\(.*|require_relative\s.*)\s*$/

/**
 * The changed line that tells most about a unit, as `+ line` or `- line`: an added line that does something first, a
 * removed one when nothing was added. Imports, comments and brackets come last, and only when nothing else changed.
 */
export function tellingLine(rows: readonly { side: 'added' | 'deleted'; text: string }[]): string | null {
  const score = (row: { side: 'added' | 'deleted'; text: string }) =>
    (SAYS_LITTLE.test(row.text) ? 0 : 4) + (row.side === 'added' ? 2 : 0) + (/[(=:]/.test(row.text) ? 1 : 0)
  let best: { side: 'added' | 'deleted'; text: string } | undefined
  for (const row of rows) if (row.text.trim() && (!best || score(row) > score(best))) best = row
  return best ? `${best.side === 'added' ? '+' : '-'} ${best.text.trim()}` : null
}

function unitNode(unit: Unit, file: CapturedFile, source: UnitSources, isChanged: ReturnType<typeof changedLookup>, results: PrepareInput['results']): ReviewNode {
  let additions = 0
  let deletions = 0
  // A unit is new when every line it holds was added, and gone when every line was removed. Blank lines do not count:
  // a diff may hand the empty line between two functions to either of them.
  let untouched = false
  // A unit whose only changed lines are blank, such as the empty line a diff added after it, did not change.
  let changedWords = false
  const changed: { side: UnitRange['side']; text: string }[] = []
  for (const range of unit.ranges) {
    const text = source(file.id, range.side).lines
    for (let line = range.startLine; line <= range.endLine; line += 1) {
      const said = (text[line - 1] ?? '').trim() !== ''
      if (isChanged(range.fileId, range.side, line)) {
        if (range.side === 'added') additions += 1
        else deletions += 1
        changed.push({ side: range.side, text: text[line - 1] ?? '' })
        changedWords ||= said
      } else if (said) untouched = true
    }
  }
  const sides = new Set(unit.ranges.map((range) => range.side))
  const unchanged = !changedWords && untouched
  const change = unchanged ? 'unchanged' : untouched || sides.size > 1 ? 'modified' : sides.has('added') ? 'added' : 'deleted'
  if (unchanged) additions = deletions = 0
  const kind = unit.role
  const testCase = kind === 'test' && !unit.helper && !unit.loose
  const named = !unit.loose && kind !== 'file'
  // A test the change removed does not run at the change's commit, so it has no result there.
  const status: NodeStatus | undefined = testCase && change !== 'deleted' ? (results?.[`${unit.path} › ${unit.symbol}`] ?? 'not-run') : undefined

  // What changed, in its own most telling line: the card shows the counts already.
  const line = tellingLine(changed)
  let summary = line ?? 'Only blank lines changed.'
  if (unit.summarized) summary = `Shown whole: this change is over the size limits.${line ? ` ${line}` : ''}`

  return {
    id: unit.id,
    kind,
    title: cleanProse(named ? (testCase ? testName(unit.symbol) : unit.symbol) : fileName(unit.path), TITLE_LIMIT),
    subtitle: unit.path,
    change: kind === 'file' ? fileChange(file) : change,
    stats: { additions, deletions },
    summary: cleanProse(summary, PROSE_LIMIT.summary),
    ...(status ? { status } : {}),
    ...(unit.supports ? { supports: [...unit.supports] } : {}),
    anchors: unit.ranges.map((range) => anchorOf(source(file.id, range.side).slice, range)),
    position: { x: 0, y: 0 },
  }
}

/** A file's change as a node reports it: added or deleted as it is, anything else modified. */
function fileChange(file: CapturedFile): ReviewNode['change'] {
  if (file.status === 'added') return 'added'
  if (file.status === 'deleted') return 'deleted'
  return 'modified'
}

function wholeFileSummary(file: CapturedFile): string {
  if (file.skipped) return 'Not read: this change is over the size limits.'
  if (file.binary) return 'A binary file. Its contents are not shown.'
  if (file.status === 'renamed') return `Renamed from ${file.oldPath}. Its contents did not change.`
  if (file.status === 'deleted') return 'Removed in this change. It was empty.'
  if (file.status === 'added') return 'New in this change. It is empty.'
  return 'Changed without a changed line, such as its file mode.'
}

/** A file with no lines to show: binary, empty, or only renamed. It is still part of the change, so it is still a node. */
function wholeFileNode(id: string, file: CapturedFile): ReviewNode {
  return {
    id,
    kind: 'file',
    title: fileName(file.path),
    subtitle: file.path,
    change: fileChange(file),
    stats: { additions: file.additions, deletions: file.deletions },
    summary: wholeFileSummary(file),
    anchors: [],
    position: { x: 0, y: 0 },
  }
}

/**
 * The change as its graph draws it: without the translations of its English locale, which would each be a node of
 * their own. The change review reads them still, and the review still lists them.
 */
function drawnPart(capture: Capture): { drawn: Capture; translations: number } {
  const left = new Set(capture.files.filter((file) => isTranslation(file.path)).map((file) => file.id))
  if (left.size === 0) return { drawn: capture, translations: 0 }
  return { drawn: { ...capture, files: capture.files.filter((file) => !left.has(file.id)), changes: capture.changes.filter((change) => !left.has(change.fileId)) }, translations: left.size }
}

export async function draftReview(input: PrepareInput): Promise<Draft> {
  const { drawn: capture, translations } = drawnPart(input.capture)
  const fileOf = new Map(input.capture.files.map((file) => [file.id, file]))
  const files: ReviewFile[] = input.capture.files.map(({ id, path, oldPath, status, binary, additions, deletions, summarized }) => ({
    id,
    path,
    ...(oldPath ? { oldPath } : {}),
    status,
    binary,
    additions,
    deletions,
    summarized,
  }))
  const headFiles = new Map<string, string>()
  const notices: string[] = []
  if (translations > 0) notices.push(`The graph draws the English locale and leaves out ${count(translations, 'translation')} of it. ${translations === 1 ? 'It is' : 'They are'} still in the change.`)

  // Pass 2: units, pairing and references.
  const extracted = prepareUnits(capture)
  const units = mergeTestSupport(extracted)
  const isChanged = changedLookup(capture)
  const source = unitSources(capture)
  const nodes: ReviewNode[] = units.map((unit) => unitNode(unit, fileOf.get(unit.fileId)!, source, isChanged, input.results))
  // What goes in and out of each changed declaration, from its parameters and return type.
  units.forEach((unit, index) => {
    if (unit.role !== 'code' || unit.loose || unit.summarized) return
    const side = unit.ranges.some((range) => range.side === 'added') ? 'added' : 'deleted'
    const io = declaredSignature(source(unit.fileId, side), unit.symbol)
    if (io && (io.in || io.out)) nodes[index]!.io = io
  })
  const covered = new Set(units.map((unit) => unit.fileId))
  let whole = 0
  for (const file of capture.files) if (!covered.has(file.id)) nodes.push(wholeFileNode(`f${(whole += 1)}`, file))

  const edges: ReviewEdge[] = []
  const candidates: CandidateWire[] = []
  const wired = new Set<string>()
  const wire = (kind: EdgeKind, from: string, to: string, label?: string) => {
    if (wired.has(`${from}>${to}`)) return
    wired.add(`${from}>${to}`)
    edges.push({ id: edgeId(kind, from, to), from, to, kind, ...(label ? { label } : {}), certainty: 'host' })
  }

  const merged = new Set(units.map((unit) => unit.id))
  for (const [test, code] of pairTests(extracted)) if (merged.has(test)) wire('exercises', test, code)
  const extractedIndex = indexUnits(extracted)
  for (const unit of units) {
    if (unit.role === 'file') continue
    for (const reference of unitReferences(unit, extracted, source, extractedIndex)) {
      // A test reaches what it names for certain as code does: by the same file, or by a name it imports from it.
      if (reference.certain) wire(unit.role === 'test' ? 'exercises' : reference.kind, unit.id, reference.to)
      else if (!wired.has(`${unit.id}>${reference.to}`)) candidates.push({ from: unit.id, to: reference.to, kind: unit.role === 'test' ? 'exercises' : reference.kind })
    }
  }

  if (input.vicinity) notices.push(...(await addVicinity(input.vicinity, { capture, nodes, files, headFiles, readHead: input.readHead, wire })))
  await wireTests({ capture, nodes, readHead: input.readHead, vicinity: input.vicinity, wire, wired })
  await addTestsFromBefore({ capture, nodes, files, headFiles, readHead: input.readHead, vicinity: input.vicinity, results: input.results, wire })
  wireDependencies({ capture, nodes, isChanged, wire })
  wireScriptRuns({ capture, nodes, units, wire })
  wireThroughHelpers({ nodes, edges, units, wire, wired })

  const summarized = capture.files.filter((file) => file.summarized).length
  if (summarized > 0) {
    notices.push(
      `${count(summarized, 'file is', 'files are')} summarized without ${summarized === 1 ? 'its' : 'their'} parts, because this change is over ${SIZE_LIMIT.files} files or ${SIZE_LIMIT.changedLines.toLocaleString('en-US')} changed lines.`,
    )
  }

  // Pass 3: the spec.
  const parsedUnchangedTests = new Map<string, UnitSource>()
  let spec: Spec | null = null
  if (input.spec == null) notices.push(NO_SPEC_NOTICE)
  else {
    spec = parseSpec(input.spec.text)
    for (const problem of spec.problems) notices.push(`The spec does not follow its format. ${problem}`)
    if (!fileOf.has(input.spec.path)) {
      files.push(unchangedFile(input.spec.path))
      headFiles.set(input.spec.path, input.spec.text)
    }
    const specFile = fileOf.get(input.spec.path)
    const original = input.spec.original ?? specFile?.base
    if (original != null) {
      for (const change of diffSpecCriteria(parseSpec(original), spec)) {
        const name = `Acceptance criterion ${change.id}`
        if (change.kind === 'weakened') {
          if (change.acceptanceChanged) notices.push(`${name} changed from the original spec. Check whether its acceptance text was weakened.`)
          if (change.proofWeakened) notices.push(`${name} lost its proof or replaced it with prose in the current spec.`)
        } else {
          notices.push(`${name} was ${change.kind} from the original spec.`)
        }
      }
    }
    const changedSpecLines = capture.changes.filter((change) => change.fileId === input.spec!.path && change.side === 'added')
    const specSlice = indexLines(input.spec.text)
    const proofById = new Map<string, SpecProof>()
    for (const entry of spec.proof) if (!proofById.has(entry.id)) proofById.set(entry.id, entry)
    const changedTestByKey = new Map<string, ReviewNode>()
    for (let i = 0; i < units.length; i += 1) {
      const unit = units[i]!
      if (unit.role === 'test' && !unit.helper && !unit.loose && unit.ranges.some((range) => range.side === 'added')) {
        const key = `${unit.path}\0${unit.symbol}`
        if (!changedTestByKey.has(key)) changedTestByKey.set(key, nodes[i]!)
      }
    }
    const unchangedTestByKey = new Map<string, ReviewNode>()
    for (const entry of nodes) {
      if (entry.kind === 'test' && entry.status !== undefined && entry.change === 'unchanged' && entry.subtitle != null) {
        const key = `${entry.subtitle}\0${entry.title}`
        if (!unchangedTestByKey.has(key)) unchangedTestByKey.set(key, entry)
      }
    }

    let unchangedTests = 0
    for (const line of spec.acceptance.filter((entry) => !entry.retired)) {
      const proof = proofById.get(line.id)
      const node: ReviewNode = {
        id: line.id,
        kind: 'criterion',
        title: line.id,
        subtitle: input.spec.path,
        change: !specFile ? 'unchanged' : specFile.status === 'added' ? 'added' : changedSpecLines.some((change) => change.startLine <= line.endLine && line.line <= change.endLine) ? 'modified' : 'unchanged',
        summary: cleanProse(line.text, HOST_TEXT_LIMIT),
        status: 'unproven',
        ...(proof ? { proof: cleanProse(proof.text, HOST_TEXT_LIMIT) } : {}),
        anchors: [anchorOf(specSlice, { fileId: input.spec.path, side: 'added', startLine: line.line, endLine: line.endLine })],
        position: { x: 0, y: 0 },
      }
      nodes.push(node)

      let reason: string | undefined
      if (!proof) {
        reason = 'This line has no Proof line.'
      } else if (proof.kind === 'test') {
        const key = `${proof.path}\0${proof.name}`
        const known = changedTestByKey.get(key) ?? unchangedTestByKey.get(key)
        const test = known ?? (await unchangedTest(proof, `t${unchangedTests + 1}`))
        const named = `\`${proof.path}\` › "${proof.name}"`
        if (!test) {
          reason = `The Proof line names a test that does not exist: ${named}.`
        } else {
          if (!known) {
            unchangedTests += 1
            nodes.push(test)
            const newKey = `${test.subtitle ?? ''}\0${test.title}`
            if (!unchangedTestByKey.has(newKey)) unchangedTestByKey.set(newKey, test)
          }
          wire('proves', line.id, test.id)
          if (test.status === 'failed') reason = `The named test failed, contradicting this criterion's proof: ${named}.`
          else if (test.status !== 'passed' && test.status !== 'proves-change') reason = `The named test has not run or passed at this candidate yet: ${named}.`
        }
      } else {
        const check = input.manualChecks?.[line.id]
        const by = cleanProse(check?.by, TITLE_LIMIT)
        if (!check || !by) {
          reason = proof.kind === 'check' ? 'The manual check has not been verified yet.' : 'The prose proof has not been verified by a test or manual check.'
        } else if (check.candidate !== undefined && check.candidate !== capture.head) {
          reason = `The manual check by ${by} does not verify this candidate; it refers to ${check.candidate}.`
        } else if (check.outcome !== undefined && check.outcome !== 'passed') {
          reason = `The manual check by ${by} failed on candidate ${capture.head}.`
        } else {
          const verified = `Verified by ${by} on candidate ${capture.head}.`
          const instruction = proof.kind === 'check' ? proof.text.slice('check:'.length).trimStart() : proof.text
          node.proof = cleanProse(`check: ${verified} ${instruction}${check.note ? ` Note: ${check.note}` : ''}`, HOST_TEXT_LIMIT)
        }
      }

      if (!reason && spec.status !== 'dropped') node.status = 'proven'
      else {
        const specWarning = spec.status === 'dropped' ? 'This spec was dropped.' : spec.status === 'draft' ? 'This spec is a draft.' : ''
        node.warning = cleanProse(`${specWarning} ${reason ?? ''}`, HOST_TEXT_LIMIT)
      }
    }
  }

  /** A test a Proof line names that this change did not touch. It joins the graph when it is really there at head. */
  async function unchangedTest(proof: Extract<SpecProof, { kind: 'test' }>, id: string): Promise<ReviewNode | undefined> {
    const captured = fileOf.get(proof.path)
    const text = captured ? captured.head : (headFiles.get(proof.path) ?? (await input.readHead(proof.path)))
    if (text == null) return undefined
    let parsed = parsedUnchangedTests.get(proof.path)
    if (!parsed) {
      parsed = unitSource(text)
      parsedUnchangedTests.set(proof.path, parsed)
    }
    const found = findDeclaration(parsed, proof.name, true)
    if (!found) return undefined
    if (!captured && !headFiles.has(proof.path)) {
      headFiles.set(proof.path, text)
      files.push(unchangedFile(proof.path))
    }
    return {
      id,
      kind: 'test',
      title: cleanProse(proof.name, TITLE_LIMIT),
      subtitle: proof.path,
      change: 'unchanged',
      stats: { additions: 0, deletions: 0 },
      summary: 'This test did not change. It is here because a Proof line names it.',
      status: input.results?.[`${proof.path} › ${proof.name}`] ?? 'not-run',
      anchors: [anchorOf(parsed.slice, { fileId: proof.path, side: 'added', ...found })],
      position: { x: 0, y: 0 },
    }
  }

  // Every wire is drawn: each test says what it covers, each helper whom it serves, and a node nothing wires says why.
  describeTests({ nodes, edges, capture, helpers: new Set(units.filter((unit) => unit.helper).map((unit) => unit.id)), vicinity: input.vicinity })
  markUnwired(nodes, edges)

  // Acceptance lines lead the list, as they lead the graph.
  const order = { criterion: 0, test: 1, code: 2, file: 3, context: 4 } as const
  nodes.sort((a, b) => order[a.kind] - order[b.kind])
  return { input, spec, files, nodes, edges, candidates, notices, headFiles }
}

type Wire = (kind: EdgeKind, from: string, to: string, label?: string) => void

/** Groups nodes with an `added` anchor by `(kind, fileId)` so `holderAt` looks only at nodes in that file. */
function indexHoldersByFile(nodes: readonly ReviewNode[], kind: ReviewNode['kind']): Map<string, ReviewNode[]> {
  const byFile = new Map<string, ReviewNode[]>()
  for (const node of nodes) {
    if (node.kind !== kind) continue
    const seen = new Set<string>()
    for (const anchor of node.anchors) {
      if (anchor.side !== 'added' || seen.has(anchor.fileId)) continue
      seen.add(anchor.fileId)
      let list = byFile.get(anchor.fileId)
      if (!list) {
        list = []
        byFile.set(anchor.fileId, list)
      }
      list.push(node)
    }
  }
  return byFile
}

function holderInIndex(byFile: ReadonlyMap<string, readonly ReviewNode[]>, path: string, line: number): ReviewNode | undefined {
  const candidates = byFile.get(path)
  if (!candidates) return undefined
  return candidates.find((node) => node.anchors.some((anchor) => anchor.fileId === path && anchor.side === 'added' && anchor.startLine <= line && line <= anchor.endLine))
}

/** The most unchanged modules a review reads to follow what a test imports, so a large test suite stays quick. */
const MOST_MODULES = 40

/**
 * Wires each changed test to the changed code it reaches: through what its file imports, directly or through an
 * unchanged module that loads it (a test importing `index.ts` reaches what `index.ts` loads), and through what the
 * call-graph scan says it uses.
 */
async function wireTests({ capture, nodes, readHead, vicinity, wire, wired }: { capture: Capture; nodes: ReviewNode[]; readHead: (path: string) => Promise<string | null>; vicinity?: Vicinity; wire: Wire; wired: ReadonlySet<string> }) {
  const changed = new Set(capture.files.map((file) => file.path))
  const fileOf = new Map(capture.files.map((file) => [file.path, file]))
  const subjectsByPath = new Map<string, ReviewNode[]>()
  const testsByPath = new Map<string, ReviewNode[]>()
  for (const node of nodes) {
    if ((node.kind === 'code' || node.kind === 'file') && node.subtitle) {
      let list = subjectsByPath.get(node.subtitle)
      if (!list) {
        list = []
        subjectsByPath.set(node.subtitle, list)
      }
      list.push(node)
    } else if (node.kind === 'test' && node.change !== 'unchanged' && node.subtitle) {
      let list = testsByPath.get(node.subtitle)
      if (!list) {
        list = []
        testsByPath.set(node.subtitle, list)
      }
      list.push(node)
    }
  }
  const reads = new Map<string, Promise<string | null>>()
  const read = (path: string) => {
    if (!reads.has(path)) reads.set(path, reads.size < MOST_MODULES ? readHead(path) : Promise.resolve(null))
    return reads.get(path)!
  }
  /** The unchanged module a path names, and its text, when it is there at head. */
  const unchangedModule = async (from: string, specifier: string): Promise<{ path: string; text: string } | null> => {
    for (const path of importCandidates(from, specifier).slice(0, 4)) {
      const text = await read(path)
      if (text != null) return { path, text }
    }
    return null
  }

  for (const [path, pathTests] of testsByPath) {
    const text = fileOf.get(path)?.head
    if (text == null) continue
    const reached = new Map<string, string>()
    for (const specifier of relativeImports(text)) {
      const direct = resolveImport(path, specifier, (candidate) => changed.has(candidate))
      if (direct) {
        reached.set(direct, `imports ${direct}`)
        continue
      }
      const module = await unchangedModule(path, specifier)
      for (const next of module ? relativeImports(module.text) : []) {
        const target = resolveImport(module!.path, next, (candidate) => changed.has(candidate))
        if (target && !reached.has(target)) reached.set(target, `imports it through ${fileName(module!.path)}`)
      }
    }
    for (const test of pathTests) {
      for (const [target, label] of reached) {
        if (fileRole(target) === 'test') continue
        const subjects = subjectsByPath.get(target)
        if (!subjects || subjects.length === 0) continue
        if (subjects.some((subject) => wired.has(`${test.id}>${subject.id}`))) continue
        const limit = Math.min(3, subjects.length)
        for (let i = 0; i < limit; i += 1) wire('exercises', test.id, subjects[i]!.id, cleanProse(label, PROSE_LIMIT.label))
      }
    }
  }
  if (vicinity?.tests?.length) {
    const testHolders = indexHoldersByFile(nodes, 'test')
    const codeHolders = indexHoldersByFile(nodes, 'code')
    for (const { test, changed: at } of vicinity.tests) {
      const from = holderInIndex(testHolders, test.path, test.line)
      const to = holderInIndex(codeHolders, at.path, at.line)
      if (from && to) wire('exercises', from.id, to.id)
    }
  }
}

/** The most unchanged tests that covered the code before the change a review shows: for one changed definition, and in all. */
export const TESTS_FROM_BEFORE = { perDefinition: 3, review: 12 } as const

/** A test that was there before the change, as found at head: its lines in its file, and how it ran when that is known. */
export function testFromBefore(id: string, test: Pick<VicinityTest['test'], 'path' | 'symbol'>, text: string | LineSlice, range: Omit<UnitRange, 'side'>, status: NodeStatus): ReviewNode {
  return {
    id,
    kind: 'test',
    title: cleanProse(testName(test.symbol), TITLE_LIMIT),
    subtitle: test.path,
    change: 'unchanged',
    stats: { additions: 0, deletions: 0 },
    summary: 'This test did not change.',
    status,
    anchors: [anchorOf(text, { ...range, side: 'added' })],
    position: { x: 0, y: 0 },
  }
}

/** A test that goes through a request, a job or the whole app, by where it lives: these say most about a change. */
const LIFE_CYCLE_TEST = /(?:^|\/)(?:requests?|integration|e2e|system|acceptance)\/|(?:^|\/)spec\/features\/|[._](?:e2e|request|integration)[._]/

/**
 * The tests the call-graph scan says use changed code and the change did not touch: each joins the review as a test
 * that was there before, wired to the code it covers, a few for each changed definition and a dozen in all, the tests
 * that go through a request first. A test joins only where it is found by its name at head, untouched by the change.
 */
async function addTestsFromBefore({ capture, nodes, files, headFiles, readHead, vicinity, results, wire }: { capture: Capture; nodes: ReviewNode[]; files: ReviewFile[]; headFiles: Map<string, string>; readHead: (path: string) => Promise<string | null>; vicinity?: Vicinity; results?: PrepareInput['results']; wire: Wire }) {
  if (!vicinity?.tests?.length) return
  const fileOf = new Map(capture.files.map((file) => [file.path, file]))
  const addedChangesByFileId = new Map<string, ChangeRange[]>()
  for (const change of capture.changes) {
    if (change.side !== 'added') continue
    let list = addedChangesByFileId.get(change.fileId)
    if (!list) {
      list = []
      addedChangesByFileId.set(change.fileId, list)
    }
    list.push(change)
  }
  const touched = (path: string, startLine: number, endLine: number) => {
    const fileId = fileOf.get(path)?.id
    const list = fileId ? addedChangesByFileId.get(fileId) : undefined
    return list != null && list.some((change) => change.startLine <= endLine && startLine <= change.endLine)
  }
  const testHolders = indexHoldersByFile(nodes, 'test')
  const codeHolders = indexHoldersByFile(nodes, 'code')
  // The tests of each changed definition, each once, in the scan's order.
  const wanted = new Map<string, VicinityTest['test'][]>()
  const wantedKeys = new Map<string, Set<string>>()
  for (const { test, changed: at } of vicinity.tests) {
    if (test.changed === true || holderInIndex(testHolders, test.path, test.line)) continue
    const code = holderInIndex(codeHolders, at.path, at.line)
    if (!code) continue
    let seen = wantedKeys.get(code.id)
    const testKey = `${test.path}\0${test.symbol}`
    if (seen?.has(testKey)) continue
    if (!seen) {
      seen = new Set()
      wantedKeys.set(code.id, seen)
    }
    seen.add(testKey)
    let list = wanted.get(code.id)
    if (!list) {
      list = []
      wanted.set(code.id, list)
    }
    list.push(test)
  }
  const made = new Map<string, ReviewNode>()
  const taken = new Map<string, number>()
  const covered = new Map<string, string[]>()
  const titleOf = new Map(nodes.map((node) => [node.id, node.title]))
  const parsedTests = new Map<string, UnitSource>()
  /** The node of a test found at head, made the first time it joins, while the review has room for one more. */
  const nodeOf = async (test: VicinityTest['test']): Promise<ReviewNode | undefined> => {
    const captured = fileOf.get(test.path)
    const text = captured ? captured.head : (headFiles.get(test.path) ?? (await readHead(test.path)))
    if (text == null) return undefined
    let parsed = parsedTests.get(test.path)
    if (!parsed) {
      parsed = unitSource(text)
      parsedTests.set(test.path, parsed)
    }
    const span = testCaseNear(parsed, test.symbol, test.line)
    if (!span || touched(test.path, span.startLine, span.endLine)) return undefined
    const key = `${test.path}:${span.startLine}`
    const known = made.get(key)
    if (known || made.size >= TESTS_FROM_BEFORE.review) return known
    if (!captured && !headFiles.has(test.path)) {
      headFiles.set(test.path, text)
      files.push(unchangedFile(test.path))
    }
    const node = testFromBefore(`b${made.size + 1}`, test, parsed.slice, { fileId: captured?.id ?? test.path, ...span }, results?.[`${test.path} › ${test.symbol}`] ?? 'not-run')
    made.set(key, node)
    nodes.push(node)
    return node
  }
  const join = async (codeId: string, test: VicinityTest['test']) => {
    const node = await nodeOf(test)
    if (!node) return
    wire('exercises', node.id, codeId)
    taken.set(codeId, (taken.get(codeId) ?? 0) + 1)
    let list = covered.get(node.id)
    if (!list) {
      list = []
      covered.set(node.id, list)
    }
    list.push(titleOf.get(codeId) ?? codeId)
  }
  // The tests that go through a request first, for every definition, then the rest, a few for each.
  for (const lifeCycle of [true, false]) {
    for (const [codeId, tests] of wanted) {
      for (const test of tests) {
        if (LIFE_CYCLE_TEST.test(test.path) !== lifeCycle) continue
        if ((taken.get(codeId) ?? 0) >= TESTS_FROM_BEFORE.perDefinition) break
        await join(codeId, test)
      }
    }
  }
  for (const node of made.values()) node.summary = cleanProse(`This test did not change. It covered ${listed([...new Set(covered.get(node.id))].slice(0, 3))} before this change.`, PROSE_LIMIT.summary)
}

/** Each test with the ids of the code it is wired to, so what covers a node, before the change or with it, is read off it. */
export function withCovers(nodes: readonly ReviewNode[], edges: readonly ReviewEdge[]): ReviewNode[] {
  const kindOf = new Map(nodes.map((node) => [node.id, node.kind]))
  const coversByTest = new Map<string, Set<string>>()
  for (const edge of edges) {
    if (edge.kind !== 'exercises' || kindOf.get(edge.to) !== 'code') continue
    let set = coversByTest.get(edge.from)
    if (!set) {
      set = new Set()
      coversByTest.set(edge.from, set)
    }
    set.add(edge.to)
  }
  return nodes.map((node) => {
    if (node.kind !== 'test') return node
    const set = coversByTest.get(node.id)
    return { ...node, covers: set ? [...set] : [] }
  })
}

/**
 * A test that calls a helper reaches what the helper reaches: each test a helper supports, and each helper that calls
 * it, is wired to the changed code the helper exercises, through it. `run_query` calls `ProductionErrors.run`, so every
 * test that runs a query does, and so does `assert_failure`, which calls `run_query`.
 */
function wireThroughHelpers({ nodes, edges, units, wire, wired }: { nodes: readonly ReviewNode[]; edges: readonly ReviewEdge[]; units: readonly Unit[]; wire: Wire; wired: ReadonlySet<string> }) {
  const helpers = nodes.filter((node) => node.kind === 'test' && node.supports)
  if (helpers.length === 0) return
  const kindOf = new Map(nodes.map((node) => [node.id, node.kind]))
  const unitOf = new Map(units.map((unit) => [unit.id, unit]))
  const helperIds = new Map<string, Set<string>>()
  const helpersBySubtitle = new Map<string, ReviewNode[]>()
  for (const helper of helpers) {
    helperIds.set(helper.id, codeIdentifiers(unitOf.get(helper.id)?.code ?? ''))
    const key = helper.subtitle ?? ''
    let list = helpersBySubtitle.get(key)
    if (!list) {
      list = []
      helpersBySubtitle.set(key, list)
    }
    list.push(helper)
  }
  const callersByHelper = new Map<string, string[]>()
  for (const helper of helpers) {
    const sameFile = helpersBySubtitle.get(helper.subtitle ?? '') ?? []
    const callers: string[] = [...(helper.supports ?? [])]
    for (const other of sameFile) {
      if (other.id !== helper.id && helperIds.get(other.id)!.has(helper.title)) callers.push(other.id)
    }
    callersByHelper.set(helper.id, callers)
  }
  const exercisesByFrom = new Map<string, string[]>()
  for (const edge of edges) {
    if (edge.kind !== 'exercises' || kindOf.get(edge.to) !== 'code') continue
    let list = exercisesByFrom.get(edge.from)
    if (!list) {
      list = []
      exercisesByFrom.set(edge.from, list)
    }
    list.push(edge.to)
  }
  // A helper that calls a helper is wired once that one is, so a chain of them goes round until nothing new is wired.
  for (let round = 0, grew = true; grew && round < 4; round += 1) {
    grew = false
    for (const helper of helpers) {
      const reached = exercisesByFrom.get(helper.id)
      if (!reached || reached.length === 0) continue
      const callers = callersByHelper.get(helper.id)!
      const label = cleanProse(`through ${helper.title}`, PROSE_LIMIT.label)
      for (const from of callers) {
        for (const target of reached) {
          if (wired.has(`${from}>${target}`)) continue
          wire('exercises', from, target, label)
          if (kindOf.get(target) === 'code') {
            let list = exercisesByFrom.get(from)
            if (!list) {
              list = []
              exercisesByFrom.set(from, list)
            }
            list.push(target)
          }
          grew = true
        }
      }
    }
  }
}

/** A call that runs a program: Open3, `system`, `spawn`, `exec`, backticks. */
const RUNS_PROGRAM = /\bOpen3\.(?:capture\w*|popen\w*|pipeline\w*)\b|(?:^|[^\w.])(?:system|spawn|exec)\s*\(|`[^`]*`|%x[({[]/m

/**
 * A test that runs a changed script by its path, as `Open3.capture3(File.expand_path("../../bin/report", __dir__))`
 * does, reaches what runs first: the script's top-level code, `exit Report.run(ARGV)`.
 */
function wireScriptRuns({ capture, nodes, units, wire }: { capture: Capture; nodes: readonly ReviewNode[]; units: readonly Unit[]; wire: Wire }) {
  const scripts = new Map<string, ReviewNode[]>()
  for (const file of capture.files) {
    if (file.head == null || fileName(file.path).includes('.') || fileRole(file.path, file.head.split('\n', 1)[0]) !== 'code') continue
    const runs = splitLines(file.head).flatMap((line, index) => (isTopStatement(line) ? [index + 1] : []))
    scripts.set(file.path, nodes.filter((node) => node.kind === 'code' && node.subtitle === file.path && node.anchors.some((anchor) => anchor.side === 'added' && runs.some((line) => anchor.startLine <= line && line <= anchor.endLine))))
  }
  if (scripts.size === 0) return
  for (const unit of units.filter((entry) => entry.role === 'test' && RUNS_PROGRAM.test(entry.code))) {
    for (const [, literal = ''] of unit.code.matchAll(/['"]([^'"\s]+)['"]/g)) {
      const path = [importPath(unit.path, literal), literal].find((candidate): candidate is string => candidate != null && scripts.has(candidate))
      for (const target of path ? scripts.get(path)! : []) wire('exercises', unit.id, target.id, cleanProse(`runs ${path}`, PROSE_LIMIT.label))
    }
  }
}

/** A manifest's lockfiles, in the same folder. */
const LOCKFILES: Record<string, readonly string[]> = {
  'package.json': ['package-lock.json', 'npm-shrinkwrap.json', 'yarn.lock', 'pnpm-lock.yaml', 'bun.lock', 'bun.lockb'],
  Gemfile: ['Gemfile.lock'],
  'Cargo.toml': ['Cargo.lock'],
  'pyproject.toml': ['poetry.lock', 'uv.lock'],
  Pipfile: ['Pipfile.lock'],
  'composer.json': ['composer.lock'],
  'go.mod': ['go.sum'],
  'mix.exs': ['mix.lock'],
}

/** The packages whose version a package.json change moves, added or removed, with the version on each side. */
export function changedPackages(base: string | null, head: string | null): Map<string, { from?: string; to?: string }> {
  const sections = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'] as const
  // Each section on its own: a package can be a peer at any version and a development dependency at a pinned one.
  const read = (text: string | null): Map<string, string> => {
    try {
      const parsed = JSON.parse(text ?? '{}') as Record<string, Record<string, unknown> | undefined>
      return new Map(sections.flatMap((section) => Object.entries(parsed[section] ?? {}).flatMap(([name, version]) => (typeof version === 'string' ? [[`${section}\u0000${name}`, version] as const] : []))))
    } catch {
      return new Map()
    }
  }
  const [before, after] = [read(base), read(head)]
  const moved = new Map<string, { from?: string; to?: string }>()
  for (const key of new Set([...before.keys(), ...after.keys()])) {
    const name = key.split('\u0000')[1]!
    const [from, to] = [before.get(key), after.get(key)]
    if (from !== to && !moved.has(name)) moved.set(name, { ...(from ? { from } : {}), ...(to ? { to } : {}) })
  }
  return moved
}

interface ParsedFileImports {
  lines: string[]
  specifiers: Map<string, string>
}

/** The moved package a node's changed lines use: one they import from it, or a line that imports it. */
function packageUsed(
  node: ReviewNode,
  packageNames: readonly string[],
  fileOf: ReadonlyMap<string, CapturedFile>,
  isChanged: ReturnType<typeof changedLookup>,
  rawCache: Map<string, ParsedFileImports>,
  ownedCache: Map<string, Map<string, string>>,
): string | null {
  const own = (specifier: string) => packageNames.find((name) => specifier === name || specifier.startsWith(`${name}/`))
  for (const anchor of node.anchors) {
    const file = fileOf.get(anchor.fileId)
    if (!file) continue
    const key = `${anchor.side}:${anchor.fileId}`
    let parsed = rawCache.get(key)
    if (!parsed) {
      const text = sideText(file, anchor.side)
      parsed = { lines: splitLines(text), specifiers: importSpecifiers(text) }
      rawCache.set(key, parsed)
    }
    let from = ownedCache.get(key)
    if (!from) {
      from = new Map<string, string>()
      for (const [name, specifier] of parsed.specifiers) {
        const owner = own(specifier)
        if (owner) from.set(name, owner)
      }
      ownedCache.set(key, from)
    }
    const { lines } = parsed
    for (let line = anchor.startLine; line <= anchor.endLine; line += 1) {
      if (!isChanged(anchor.fileId, anchor.side, line)) continue
      const said = lines[line - 1] ?? ''
      const loaded = /(?:from|require\(|import\()\s*['"]([^'"]+)['"]/.exec(said)?.[1]
      const loadedOwner = loaded ? own(loaded) : undefined
      if (loadedOwner) return loadedOwner
      if (from.size > 0) {
        for (const name of codeIdentifiers(said)) if (from.has(name)) return from.get(name)!
      }
    }
  }
  return null
}

/**
 * Wires a manifest to its lockfile, and to the code and tests that use a package whose version it moves: a test that
 * only changed because a dependency renamed something is tied to the change that renamed it.
 */
function wireDependencies({ capture, nodes, isChanged, wire }: { capture: Capture; nodes: ReviewNode[]; isChanged: ReturnType<typeof changedLookup>; wire: Wire }) {
  const fileOf = new Map(capture.files.map((file) => [file.id, file]))
  const nodeByPath = new Map<string, ReviewNode>()
  const changedCodeOrTests: ReviewNode[] = []
  for (const node of nodes) {
    if ((node.kind === 'file' || node.kind === 'code') && node.subtitle && !nodeByPath.has(node.subtitle)) {
      nodeByPath.set(node.subtitle, node)
    }
    if ((node.kind === 'code' || node.kind === 'test') && node.change !== 'unchanged') {
      changedCodeOrTests.push(node)
    }
  }
  const rawImportCache = new Map<string, ParsedFileImports>()
  for (const file of capture.files) {
    const name = fileName(file.path)
    const folder = file.path.slice(0, file.path.length - name.length)
    const manifest = LOCKFILES[name] ? nodeByPath.get(file.path) : undefined
    if (!manifest) continue
    for (const lockfile of LOCKFILES[name]!) {
      const lock = nodeByPath.get(`${folder}${lockfile}`)
      if (!lock) continue
      wire('configures', lock.id, manifest.id, 'lockfile for')
      lock.summary = `The lockfile for ${file.path}: it pins what that file asks for.`
    }
    if (name !== 'package.json') continue
    const packages = changedPackages(file.base, file.head)
    if (packages.size === 0) continue
    manifest.summary = cleanProse(`Moves ${listed([...packages].slice(0, 3).map(([pkg, { from, to }]) => `${pkg} ${from ? `from ${from} ` : ''}to ${to ?? 'nothing'}`))}${packages.size > 3 ? `, and ${count(packages.size - 3, 'more package')}` : ''}.`, PROSE_LIMIT.summary)
    const packageNames = [...packages.keys()]
    const ownedCache = new Map<string, Map<string, string>>()
    for (const node of changedCodeOrTests) {
      const pkg = packageUsed(node, packageNames, fileOf, isChanged, rawImportCache, ownedCache)
      if (!pkg) continue
      const { from, to } = packages.get(pkg)!
      if (node.kind === 'code') wire('configures', manifest.id, node.id, cleanProse(`${pkg} ${from ?? 'new'} → ${to ?? 'gone'}`, PROSE_LIMIT.label))
      else wire('exercises', node.id, manifest.id, cleanProse(`uses ${pkg}${to ? ` ${to}` : ''}`, PROSE_LIMIT.label))
    }
  }
}

/** A few names, quoted: `"a", "b" and 3 more`. */
function some(names: readonly string[], shown = 2): string {
  const quoted = names.slice(0, shown).map((name) => `"${name}"`)
  return names.length > shown ? `${quoted.join(', ')} and ${names.length - shown} more` : listed(quoted)
}

const RESULT_WORDS: Partial<Record<NodeStatus, string>> = { passed: 'It passed.', failed: 'It failed.', 'not-run': 'Not run yet.', 'proves-change': 'It proves the change.' }

function formatRemovedTestWords(said: string, reaches: boolean): string {
  return cleanProse(`Removed by this change.${reaches ? ` ${said.replace(/^Covers /, 'It covered ')}` : ''}`, PROSE_LIMIT.summary)
}

/** What a test the change removed says: that it is gone, and what it covered. */
export function removedTestWords(nodes: readonly ReviewNode[], edges: readonly ReviewEdge[], test: ReviewNode): string {
  const { said, reaches } = testCovers(nodes, edges, test)
  return formatRemovedTestWords(said, reaches)
}

function testCoversIndexed(byId: ReadonlyMap<string, ReviewNode>, exercisesByFrom: ReadonlyMap<string, readonly ReviewEdge[]>, test: ReviewNode): { said: string; reaches: boolean } {
  const out = exercisesByFrom.get(test.id) ?? []
  const subjectSet = new Set<string>()
  const packages: string[] = []
  for (const edge of out) {
    const target = byId.get(edge.to)
    if (!target) continue
    if (target.kind !== 'file') subjectSet.add(target.title)
    else if (edge.label?.startsWith('uses ')) packages.push(edge.label.slice('uses '.length))
  }
  const subjects = [...subjectSet]
  if (subjects.length) return { said: `Covers ${listed(subjects.slice(0, 3))}${subjects.length > 3 ? ` and ${count(subjects.length - 3, 'more')}` : ''}.`, reaches: true }
  if (packages.length) return { said: `Changed with ${packages[0]}.`, reaches: true }
  return { said: 'It reaches none of the code this change touched.', reaches: false }
}

/** What a test covers, in words, from its wires: the code it reaches by name, else the package it changed with. */
export function testCovers(nodes: readonly ReviewNode[], edges: readonly ReviewEdge[], test: ReviewNode): { said: string; reaches: boolean } {
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const out = edges.filter((edge) => edge.from === test.id && edge.kind === 'exercises')
  const subjects = [...new Set(out.map((edge) => byId.get(edge.to)).filter((entry): entry is ReviewNode => entry != null && entry.kind !== 'file').map((entry) => entry.title))]
  const packages = out.filter((edge) => byId.get(edge.to)?.kind === 'file' && edge.label?.startsWith('uses ')).map((edge) => edge.label!.slice('uses '.length))
  if (subjects.length) return { said: `Covers ${listed(subjects.slice(0, 3))}${subjects.length > 3 ? ` and ${count(subjects.length - 3, 'more')}` : ''}.`, reaches: true }
  if (packages.length) return { said: `Changed with ${packages[0]}.`, reaches: true }
  return { said: 'It reaches none of the code this change touched.', reaches: false }
}

/**
 * The words of every changed test, once every wire is drawn: a test case says what it covers and how it ran, and a
 * helper says it is one, which tests use it, what it covers and what changed in it.
 */
function describeTests({ nodes, edges, capture, helpers, vicinity }: { nodes: ReviewNode[]; edges: readonly ReviewEdge[]; capture: Capture; helpers: ReadonlySet<string>; vicinity?: Vicinity }) {
  const fileOf = new Map(capture.files.map((file) => [file.path, file]))
  const byId = new Map(nodes.map((node) => [node.id, node]))
  const exercisesByFrom = new Map<string, ReviewEdge[]>()
  for (const edge of edges) {
    if (edge.kind !== 'exercises') continue
    let list = exercisesByFrom.get(edge.from)
    if (!list) {
      list = []
      exercisesByFrom.set(edge.from, list)
    }
    list.push(edge)
  }
  const parsedByPath = new Map<string, UnitSource>()
  const vicinityTestsByChangedPath = new Map<string, VicinityTest[]>()
  for (const link of vicinity?.tests ?? []) {
    let list = vicinityTestsByChangedPath.get(link.changed.path)
    if (!list) {
      list = []
      vicinityTestsByChangedPath.set(link.changed.path, list)
    }
    list.push(link)
  }
  for (const node of nodes) {
    if (node.kind !== 'test' || node.change === 'unchanged') continue
    const { said: covers, reaches } = testCoversIndexed(byId, exercisesByFrom, node)
    if (!helpers.has(node.id)) {
      node.summary = node.change === 'deleted' ? formatRemovedTestWords(covers, reaches) : cleanProse(`${covers} ${RESULT_WORDS[node.status ?? 'not-run'] ?? ''}`, PROSE_LIMIT.summary)
      continue
    }
    // Who uses the helper: the tests in its own file that call it, and those elsewhere the scan saw use it.
    let own: string[] = []
    if (node.subtitle) {
      const text = fileOf.get(node.subtitle)?.head
      if (text != null) {
        let parsed = parsedByPath.get(node.subtitle)
        if (!parsed) {
          parsed = unitSource(text)
          parsedByPath.set(node.subtitle, parsed)
        }
        own = testsThatUse(parsed, node.title)
      }
    }
    const elsewhere: string[] = []
    if (vicinityTestsByChangedPath.size > 0) {
      for (const link of vicinity?.tests ?? []) {
        if (link.test.path !== node.subtitle && node.anchors.some((anchor) => anchor.fileId === link.changed.path && anchor.side === 'added' && anchor.startLine <= link.changed.line && link.changed.line <= anchor.endLine)) {
          elsewhere.push(link.test.symbol)
        }
      }
    }
    const users = [...new Set([...own, ...elsewhere])]
    const used = users.length ? `A test helper, used by ${count(users.length, 'test')}: ${some(users)}.` : 'A test helper no test calls by name.'
    node.summary = cleanProse(`${used} ${reaches ? `${covers} ` : ''}${node.summary}`, PROSE_LIMIT.summary)
  }
}

/** Why nothing wires a node, in a few words, by what it is. */
function unwiredWhy(node: ReviewNode): string {
  if (node.kind === 'criterion') return node.status === 'proven' ? 'Verified by a manual check, not a test.' : 'No test in this change proves it.'
  if (node.kind === 'test') return node.supports?.length ? 'A helper of the tests beside it: it reaches none of the code this change touched.' : 'It reaches none of the code this change touched.'
  if (node.kind === 'file' && ['md', 'markdown', 'txt', 'rst', 'adoc'].includes(extensionOf(node.subtitle ?? ''))) return 'Documentation: no code in this change reads it.'
  if (node.kind === 'file') return 'Nothing in this change reads it.'
  // The life cycle says how far the scan looked for a way in, and found none.
  if (node.entry) return 'A request enters here, and no test in this change reaches it.'
  const looked = node.lifecycle?.role === 'changed' ? node.lifecycle.path : undefined
  if (looked) return cleanProse(`${looked.replace(/\.$/, '')}, and no test in this change reaches it.`, PROSE_LIMIT.summary)
  return 'No test or code in this change reaches it.'
}

/** A node still without a wire says why, so the graph can set it apart with its reason. */
function markUnwired(nodes: ReviewNode[], edges: readonly ReviewEdge[]) {
  const linked = new Set(edges.flatMap((edge) => [edge.from, edge.to]))
  for (const node of nodes) {
    if (node.kind === 'context' || linked.has(node.id)) delete node.unwired
    else node.unwired = unwiredWhy(node)
  }
}

export interface ModelRequest {
  change: { title: string; risk?: string }
  spec: { outcome: string; acceptance: { id: string; text: string }[]; steps: { id: string; serves: string[]; text: string }[]; outOfScope: string[]; openQuestions: string[] } | null
  /**
   * Every node the host prepared. `changes` holds its changed lines, removed before added. `io` is what the host read
   * from the declaration, and `code` the first lines of an unchanged context node.
   */
  nodes: { id: string; kind: string; path: string; title: string; changes: string; io?: NodeIO; code?: string; status?: NodeStatus; warning?: string }[]
  /** Wires the host already drew. */
  wires: CandidateWire[]
  /** Connections the host saw by name and could not confirm. */
  candidates: CandidateWire[]
  /** Each test's path through the code, along the host's wires. */
  paths: ReviewPath[]
}

/** How many lines of an unchanged context node the model reads. */
const CONTEXT_LINES = 12

/**
 * What the model is given: prepared ids, the wires already drawn, the candidate wires and the spec.
 * No line range and no hash leaves the host.
 */
export function modelRequest(draft: Draft): ModelRequest {
  const { capture } = draft.input
  const fileOf = new Map(capture.files.map((file) => [file.id, file]))
  const limit = Math.max(8, Math.min(60, Math.floor(2400 / Math.max(1, draft.nodes.length))))
  const sources = new Map<string, string[]>()
  const source = (fileId: string, side: 'added' | 'deleted') => {
    const key = `${side}:${fileId}`
    let lines = sources.get(key)
    if (!lines) {
      const file = fileOf.get(fileId)
      const text = file ? sideText(file, side) : side === 'added' ? draft.headFiles.get(fileId) : undefined
      lines = text != null ? splitLines(text) : []
      sources.set(key, lines)
    }
    return lines
  }
  const changesByFileSide = new Map<string, ChangeRange[]>()
  for (const change of capture.changes) {
    const key = `${change.side}:${change.fileId}`
    let list = changesByFileSide.get(key)
    if (!list) {
      list = []
      changesByFileSide.set(key, list)
    }
    list.push(change)
  }
  const changesOf = (node: ReviewNode) => {
    const rows: string[] = []
    for (const side of ['deleted', 'added'] as const) {
      for (const anchor of node.anchors) {
        if (anchor.side !== side) continue
        const fileChanges = changesByFileSide.get(`${side}:${anchor.fileId}`)
        if (!fileChanges) continue
        const text = source(anchor.fileId, side)
        for (const change of fileChanges) {
          for (let line = Math.max(change.startLine, anchor.startLine); line <= Math.min(change.endLine, anchor.endLine); line += 1) {
            rows.push(`${side === 'added' ? '+' : '-'} ${(text[line - 1] ?? '').slice(0, 200)}`)
          }
        }
      }
    }
    return rows.length <= limit ? rows.join('\n') : [...rows.slice(0, limit), `… ${rows.length - limit} more changed lines`].join('\n')
  }

  return {
    change: { title: draft.input.change.title, ...(draft.input.change.risk ? { risk: draft.input.change.risk } : {}) },
    spec: draft.spec && {
      outcome: draft.spec.outcome,
      acceptance: draft.spec.acceptance.filter((line) => !line.retired).map(({ id, text }) => ({ id, text })),
      steps: draft.spec.steps.filter((step) => !step.retired).map(({ id, serves, text }) => ({ id, serves, text })),
      outOfScope: draft.spec.outOfScope,
      openQuestions: draft.spec.openQuestions,
    },
    nodes: draft.nodes.map((node) => ({
      id: node.id,
      kind: node.kind,
      path: node.subtitle ?? '',
      title: node.title,
      changes: node.kind === 'criterion' || node.kind === 'context' ? '' : changesOf(node),
      ...(node.io ? { io: node.io } : {}),
      ...(node.kind === 'context' ? { code: contextCode(node) } : {}),
      ...(node.status ? { status: node.status } : {}),
      ...(node.warning ? { warning: node.warning } : {}),
    })),
    wires: draft.edges.map(({ from, to, kind }) => ({ from, to, kind })),
    candidates: draft.candidates,
    paths: testPaths(draft.nodes, draft.edges),
  }

  function contextCode(node: ReviewNode): string {
    const anchor = node.anchors[0]
    if (!anchor) return ''
    const hasHead = fileOf.get(anchor.fileId)?.head != null || draft.headFiles.has(anchor.fileId)
    if (!hasHead) return ''
    return source(anchor.fileId, 'added')
      .slice(anchor.startLine - 1, Math.min(anchor.endLine, anchor.startLine - 1 + CONTEXT_LINES))
      .map((line) => line.slice(0, 200))
      .join('\n')
  }
}
