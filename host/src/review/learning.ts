/** Review decisions stay on this Mac. This is a bounded index over the existing assessment artifacts, not
 * another transcript. Only the live host writes it; each read/replace runs without yielding to another verdict. */
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, realpathSync } from 'node:fs'
import { join } from 'node:path'
import { atomicJson, learningEnabled } from 'hobkin/src/cli/config.mjs'
import { learningGeneration } from 'hobkin/src/cli/learning/store.mjs'
import { githubRepoOf } from 'hobkin/src/cli/work/issues.mjs'
import { paths, readProject } from 'hobkin/src/cli/work/store.mjs'
import { reviewIdOf, type ReviewTarget } from '#shared/review/ids.ts'
import { captureReview, readSnapshot, type ReviewSnapshot } from '../../../packages/change-review/src/learning.ts'
import { isFullHeadSha } from '../../../packages/change-review/src/property-evidence.ts'
import { assessTestEvidence } from '../../../packages/change-review/src/test-evidence.ts'
import { assessmentFolder } from './assessment.ts'
import { readCodeHosts } from './code-hosts.ts'

type Range = { base: string; head: string }
type Decision = 'approved' | 'accepted-merge'
type Entry = { target: string; at: number; decision: Decision; snapshot: ReviewSnapshot }
interface Options {
  data: () => string | null
  log?: (line: string) => void
}

const RECENT = 24
const hash = (value: string) => createHash('sha256').update(value).digest('hex')
const object = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)

/** Neither the Work screen's cached origin nor a mutable code-host alias identifies a repository. */
function projectOf(data: string, target: ReviewTarget): string | null {
  const github = (repo: string) => hash(JSON.stringify(['github', repo.toLowerCase()]))
  if (target.kind === 'pull') {
    const repo = (target.owner + '/' + target.repo).toLowerCase()
    if (!target.host) return github(repo)
    const host = readCodeHosts(data).hosts.find(h => h.name === target.host)
    return host ? hash(JSON.stringify(['named', host.name, new URL(host.web).href, host.git, host.api, repo])) : null
  }
  const project = readProject(data, target.slug)
  if (!project) return null
  const folder = realpathSync(project.path ?? paths(data, target.slug).clone)
  const git = lstatSync(join(folder, '.git'))
  if (!git.isDirectory() && !git.isFile()) return null
  // One local read per boundary, never per symbol. An empty remote list confirms a local-only checkout;
  // failure or an ambiguous origin is not permission to fall back to the slug.
  const remotes = execFileSync('git', ['-C', folder, 'remote', '-v'], {
    encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000, maxBuffer: 64 * 1024,
  })
  const origins = [...remotes.matchAll(/^origin\t(.+) \(fetch\)$/gm)]
  if (remotes.trim() && origins.length !== 1) return null
  const origin = origins[0]?.[1] ?? null
  const repo = githubRepoOf(origin)
  return repo ? github(repo) : hash(JSON.stringify(['local', folder, git.dev, git.ino, origin]))
}

function read(file: string, max: number): unknown {
  const stat = lstatSync(file, { throwIfNoEntry: false })
  if (!stat) return null
  if (!stat.isFile() || stat.mode & 0o077 || stat.size > max) throw Error('Not a private review record')
  return JSON.parse(readFileSync(file, 'utf8'))
}

function completed(root: string, target: ReviewTarget, { base, head }: Range, project: string): ReviewSnapshot | null {
  if (!isFullHeadSha(base) || !isFullHeadSha(head)) return null
  const folder = assessmentFolder(root, target, head)
  const summary = read(join(folder, 'summary.json'), 64 * 1024)
  if (!object(summary) || summary.learningProject !== project || summary.carried || !object(summary.range) || summary.range.base !== base || summary.range.head !== head ||
      typeof summary.at !== 'string' || !Number.isFinite(Date.parse(summary.at))) return null
  const graph = read(join(folder, 'graph.json'), 8 * 1024 * 1024)
  if (!object(graph) || graph.schema !== 'review-graph/1' || graph.test_evidence_version !== 1 ||
      graph.base !== base || graph.head !== head || !Array.isArray(graph.nodes)) return null
  if (assessTestEvidence({ nodes: graph.nodes, runs: Array.isArray(graph.runs) ? graph.runs : undefined }).obsolete) return null
  // The engine projects only digests and enums. Validate that projection again before persisting it.
  return readSnapshot(captureReview({ base, head, nodes: graph.nodes }))
}

function entries(file: string, project: string, generation: string): Entry[] {
  const index = read(file, 4 * 1024 * 1024)
  if (!object(index) || index.project !== project || index.generation !== generation || !Array.isArray(index.recent)) return []
  const result: Entry[] = []
  for (const row of index.recent.slice(0, RECENT)) {
    if (!object(row) || typeof row.target !== 'string' || !/^[a-f0-9]{64}$/.test(row.target) ||
        typeof row.at !== 'number' || !Number.isSafeInteger(row.at) ||
        (row.decision !== 'approved' && row.decision !== 'accepted-merge')) continue
    const snapshot = readSnapshot(row.snapshot)
    if (snapshot) result.push({ target: row.target, at: row.at, decision: row.decision, snapshot })
  }
  return result
}

export function reviewLearning(root: string, options: Options) {
  function index(target: ReviewTarget, mode: 'history' | 'record' | 'forget', pinned?: string) {
    const data = options.data()
    if (!data || (mode === 'record' && !learningEnabled(data))) return null
    // Check a pending request's opt-out and clear after resolving its possibly changed checkout.
    const current = mode === 'history' ? projectOf(data, target) : undefined
    if (mode === 'history' && (current !== pinned || !learningEnabled(data))) return null
    const generation = learningGeneration(data, mode === 'record')
    if (!generation) return null
    const project = current ?? projectOf(data, target)
    if (!project) return null
    const file = join(root, 'client', 'review-learning', project + '.json')
    return { file, project, generation, key: hash(reviewIdOf(target)), recent: entries(file, project, generation) }
  }
  const unavailable = () => options.log?.('Change Review: project learning unavailable; the review and verdict are unchanged.')
  return {
    /** Pin identity before checkout, but never capture the observations themselves until the request. */
    observations(target: ReviewTarget) {
      try {
        const data = options.data()
        const project = data && learningEnabled(data) ? projectOf(data, target) : null
        if (!project) return undefined
        return {
          project,
          history(): ReviewSnapshot[] {
            try {
              return index(target, 'history', project)?.recent.map(row => row.snapshot) ?? []
            } catch { unavailable(); return [] }
          },
        }
      } catch { unavailable(); return undefined }
    },
    record(target: ReviewTarget, range: Range, decision: Decision) {
      try {
        const value = index(target, 'record')
        if (!value) return
        const snapshot = completed(root, target, range, value.project)
        if (!snapshot?.parts.length) return
        const { file, key, project, recent, generation } = value
        const row: Entry = { target: key, at: Date.now(), decision, snapshot }
        atomicJson(file, { project, generation, recent: [row, ...recent.filter(r => r.target !== key)].slice(0, RECENT) })
      } catch { unavailable() }
    },
    forget(target: ReviewTarget) {
      try {
        const value = index(target, 'forget')
        if (!value) return
        const { file, key, project, recent, generation } = value
        const kept = recent.filter(r => r.target !== key)
        if (kept.length !== recent.length) atomicJson(file, { project, generation, recent: kept })
      } catch { unavailable() }
    },
  }
}

export type ReviewLearning = ReturnType<typeof reviewLearning>
