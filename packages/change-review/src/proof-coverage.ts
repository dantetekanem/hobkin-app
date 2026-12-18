import { lstat, realpath } from 'node:fs/promises'
import { join } from 'node:path'
import { loadPrompt } from './config.ts'
import { proofNode } from './node-runtime.ts'
import { gitRepo, runProgram } from './git.ts'

export interface ProofCoverageInput {
  cwd: string
  base: string
  head: string
  paths: readonly string[]
  signal?: AbortSignal
  ask: (prompt: string) => Promise<string>
}
export interface ProofCoverageReceipt { spec: string; models: string[]; tests: string[] }
interface Case { path: string; name: string }
interface Model { path: string; actions: string[]; properties: string[]; theorems: string[] }
interface Criterion { id: string; acceptance: string; models: Model[]; implementation: string[]; positive: Case[]; negative: Case[] }
interface Contract { version: 1; criteria: Criterion[] }

const SPEC = /^_specs\/\d{3}-[a-z0-9-]+\/proof-coverage\.json$/
const filePath = (value: unknown): value is string => typeof value === 'string' && /^[\w.\/-]+$/.test(value) && value.split('/').every(part => part && part !== '.' && part !== '..' && part !== '.git' && !part.startsWith('-'))
const text = (value: unknown): value is string => typeof value === 'string' && value.trim() !== '' && !/[\r\n]/.test(value)
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && new Set(a).size === a.length && a.every(value => b.includes(value))
const subset = (a: readonly string[], b: readonly string[]) => a.every(value => b.includes(value))
const distinct = <T>(values: T[]) => [...new Set(values)]
const caseKey = (item: Case) => `${item.path}\0${item.name}`
const modelCfg = (path: string) => path.replace(/\.tla$/, '.cfg')
const testPath = (value: unknown): value is string => filePath(value) && /(?:^|\/)(?:tests?|__tests__)\/.+\.(?:test|spec)\.[cm]?[jt]s$/.test(value)
const validCase = (item: Case) => item && testPath(item.path) && text(item.name)
const nonemptyList = <T>(items: T[], valid: (item: T) => boolean) => Array.isArray(items) && items.length > 0 && items.every(valid)
const identifier = (name: string) => typeof name === 'string' && /^[A-Za-z_]\w*$/.test(name)
const validModel = (item: Model) => item && filePath(item.path) && /^_specs\/tla\/(?:[\w-]+\/)+[\w-]+\.tla$/.test(item.path)
  && [item.actions, item.properties, item.theorems].every(names => nonemptyList(names, identifier))
const sourcePath = (path: string) => filePath(path) && /\.(?:[cm]?[jt]sx?|rs|rb|py|go|swift)$/.test(path)
  && !/(?:credential|secret|private[-_]?key)/i.test(path)

function parseContract(raw: string): Contract | undefined {
  const value = JSON.parse(raw) as Contract
  if (value.version !== 1 || !Array.isArray(value.criteria) || !value.criteria.length || value.criteria.length > 20) return
  for (const item of value.criteria) {
    if (!item || !text(item.id) || !text(item.acceptance) || !Array.isArray(item.models) || !item.models.every(validModel)) return
    if (!nonemptyList(item.implementation, sourcePath) || !nonemptyList(item.positive, validCase) || !nonemptyList(item.negative, validCase)) return
    if (item.positive.some(positive => item.negative.some(negative => caseKey(positive) === caseKey(negative)))) return
    if (distinct(item.models.map(model => model.path)).length !== item.models.length) return
  }
  if (distinct(value.criteria.map(item => item.id)).length !== value.criteria.length || !value.criteria.some(item => item.models.length)) return
  return value
}

function preserves(before: Contract, after: Contract): boolean {
  return before.criteria.every(old => {
    const current = after.criteria.find(item => item.id === old.id)
    return current && current.acceptance === old.acceptance && subset(old.implementation, current.implementation) && subset(old.positive.map(caseKey), current.positive.map(caseKey)) && subset(old.negative.map(caseKey), current.negative.map(caseKey)) && old.models.every(model => current.models.some(next => next.path === model.path && subset(model.actions, next.actions) && subset(model.properties, next.properties) && subset(model.theorems, next.theorems)))
  })
}

function requirements(source: string, spec: string) {
  const front = /^---\n([\s\S]+?)\n---\n/.exec(source)
  if (!front) return
  const { id, depends } = JSON.parse(front[1]!)
  if (`_specs/${id}/spec.md` !== spec || !Array.isArray(depends) || !depends.every(dep => typeof dep === 'string' && /^\d{3}-[a-z0-9-]+$/.test(dep))) return
  const sections = source.split(/^## Acceptance\s*$/m)
  if (sections.length !== 2) return
  const lines = sections[1]!.split(/^## /m)[0]!.trim().split('\n').map(line => line.trim()).filter(Boolean)
  const criteria = new Map<string, string>()
  for (const line of lines) {
    if (/^- ~~A\d+\..+?~~/.test(line)) continue
    const match = /^- (A\d+)\. (.+)$/.exec(line)
    if (!match || criteria.has(match[1]!)) return
    criteria.set(match[1]!, match[2]!)
  }
  if (criteria.size) return { criteria, dependencies: depends.map((dep: string) => `_specs/${dep}/spec.md`) as string[] }
}

async function passingCases(cwd: string, file: string, node: string | undefined, signal?: AbortSignal) {
  // Conformance cases only observe the checked-out implementation. Don't give them the host's environment or write access.
  const args = ['--permission', `--allow-fs-read=${cwd}`, '--experimental-test-isolation=none', '--test', '--test-reporter=tap', `./${file}`]
  if (!node) return
  const result = await runProgram(node, args, {
    cwd, env: { LANG: 'C' }, ...(signal ? { signal } : {}), timeoutMs: 60_000, group: true, maxBytes: 64_000,
  })
  if (!result.started || result.code !== 0 || result.timedOut || result.aborted || result.overflow || result.signal) return
  const lines = result.stdout.toString('utf8').split('\n')
  if (!['fail', 'skipped', 'todo', 'cancelled'].every(key => lines.includes(`# ${key} 0`))) return
  const passed = new Map<string, string>()
  for (const line of lines) {
    const name = /^ok \d+ - (.+)$/.exec(line)?.[1]
    if (!name) continue
    if (passed.has(name)) return
    passed.set(name, line)
  }
  return passed
}

/** Produces evidence only for a complete, single-spec committed change and exact passing named Node cases. */
export async function verifyProofCoverage({cwd, base, head, paths, ask, signal}: ProofCoverageInput): Promise<ProofCoverageReceipt | undefined> {
  try {
    const repo = gitRepo(cwd)
    cwd = await realpath(await repo.top())
    const [resolvedHead, resolvedBase, currentHead, isClean] = await Promise.all([
      repo.resolve(head),
      repo.resolve(base),
      repo.head(),
      repo.clean(),
    ])
    if (resolvedHead !== head || resolvedBase !== base || currentHead !== head || !isClean) return
    if (await repo.mergeBase(base, head) !== base) return
    const meta = await repo.meta(base, head)
    const changed = distinct(meta.files.flatMap(file => [file.path, ...(file.oldPath ? [file.oldPath] : [])]))
    if (!changed.length || !sameSet(distinct([...paths]), changed) || !changed.every(filePath)) return
    const manifests = changed.filter(path => SPEC.test(path))
    if (manifests.length !== 1 || signal?.aborted) return
    const manifest = manifests[0]!
    const blobCache = new Map<string, string | null>()
    const raw = await repo.text(head, manifest)
    blobCache.set(`head\0${manifest}`, raw)
    const contract = raw && raw.length <= 64_000 && parseContract(raw)
    if (!contract) return
    const spec = manifest.replace(/proof-coverage\.json$/, 'spec.md')
    const models = distinct(contract.criteria.flatMap(item => item.models.map(model => model.path)))
    const cases = [...new Map(contract.criteria.flatMap(item => [...item.positive, ...item.negative]).map(item => [caseKey(item), item])).values()]
    const allowed = [spec, manifest, ...models, ...models.map(modelCfg), ...cases.map(item => item.path)]
    if (!subset(changed, allowed) || !models.every(path => changed.includes(path)) || cases.length > 12) return
    const [previousContract, previousSpec, currentSpec] = await Promise.all([
      repo.text(base, manifest),
      repo.text(base, spec),
      repo.text(head, spec),
    ])
    blobCache.set(`base\0${manifest}`, previousContract)
    blobCache.set(`base\0${spec}`, previousSpec)
    blobCache.set(`head\0${spec}`, currentSpec)
    const old = previousSpec && requirements(previousSpec, spec)
    const current = requirements(currentSpec ?? '', spec)
    if (!old || !current || !sameSet(old.dependencies, current.dependencies)) return
    if (![...old.criteria].every(([id, statement]) => current.criteria.get(id) === statement)) return
    if (current.criteria.size !== contract.criteria.length || !contract.criteria.every(item => current.criteria.get(item.id) === item.acceptance)) return
    const files = distinct([...allowed, ...current.dependencies, ...contract.criteria.flatMap(item => item.implementation)])
    if (files.length > 40) return
    if (previousContract) {
      const previous = parseContract(previousContract)
      if (!previous || !previousSpec || !preserves(previous, contract)) return
    }
    const missingSpecs: { rev: string; path: string; key: string }[] = []
    for (const file of files) {
      const headKey = `head\0${file}`
      if (!blobCache.has(headKey)) missingSpecs.push({ rev: head, path: file, key: headKey })
      const baseKey = `base\0${file}`
      if (!blobCache.has(baseKey)) missingSpecs.push({ rev: base, path: file, key: baseKey })
    }
    if (missingSpecs.length) {
      const fetched = repo.texts
        ? await repo.texts(missingSpecs)
        : await Promise.all(missingSpecs.map(({ rev, path }) => repo.text(rev, path)))
      for (let i = 0; i < missingSpecs.length; i += 1) blobCache.set(missingSpecs[i]!.key, fetched[i]!)
    }
    const evidence: {path:string; base:string|null; head:string}[] = []
    let bytes = 0
    for (const file of files) {
      const after = blobCache.get(`head\0${file}`) ?? null
      const before = blobCache.get(`base\0${file}`) ?? null
      if (!after || await realpath(join(cwd, file)) !== join(cwd, file) || !(await lstat(join(cwd, file))).isFile()) return
      bytes += Buffer.byteLength(after) + Buffer.byteLength(before ?? '')
      if (bytes > 180_000) return
      evidence.push({path:file,base:before,head:after})
    }
    const sources = new Map(evidence.map(entry => [entry.path, entry.head]))
    const theoremPatterns = new Map<string, RegExp>()
    const theoremPattern = (name: string) => {
      let pattern = theoremPatterns.get(name)
      if (!pattern) {
        pattern = new RegExp(`^\\s*(THEOREM|LEMMA|PROPOSITION|COROLLARY)\\s+${name}\\s*==`, 'm')
        theoremPatterns.set(name, pattern)
      }
      return pattern
    }
    for (const item of contract.criteria) for (const model of item.models) {
      const source = sources.get(model.path)!
      if (!model.theorems.every(name => theoremPattern(name).test(source))) return
    }

    const node = proofNode()
    const receipts = []
    for (const file of distinct(cases.map(item => item.path))) {
      if (!await repo.clean() || await repo.head() !== head) return
      const passed = await passingCases(cwd, file, node, signal)
      for (const item of cases.filter(entry => entry.path === file)) {
        const output = passed?.get(item.name)
        if (!output) return
        receipts.push({ ...item, output })
      }
    }
    if (!await repo.clean() || await repo.head() !== head) return
    const instructions = loadPrompt('proof-coverage.md')
    const verdict = JSON.parse(await ask(`${instructions}\n\n${JSON.stringify({base, head, changed, evidence, receipts})}`))
    if (verdict?.verified !== true || !Array.isArray(verdict.criteria)) return
    const notes: {id: string; correspondence: string; boundary: string; negative: string}[] = verdict.criteria
    if (!notes.every(note => note && [note.id, note.correspondence, note.boundary, note.negative].every(text)) || !sameSet(notes.map(note => note.id), contract.criteria.map(item => item.id))) return
    if (!await repo.clean() || await repo.head() !== head) return
    return {spec, models, tests: distinct(cases.map(item => item.path))}
  } catch {
    return undefined
  }
}
