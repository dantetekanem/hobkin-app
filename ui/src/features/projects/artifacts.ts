import { scrubText } from '#shared/integrations/redact.ts'
import type { DecidedChange } from '#shared/protocol/metrics.ts'
import type { ProofRunSummary } from '#shared/protocol/proofs.ts'
import type { FinishedGroup, RunGuide, WorkProject, YoloMerge } from '#shared/protocol/work.ts'
import { triageOf, type Report } from '#shared/reports/report.ts'
import { pullUrl, reviewIdOf, targetOfReviewId } from '#shared/review/ids.ts'
import type { ReviewListItem } from '#shared/review/status.ts'
import { fileKind, noteKey, type LocalArtifact, type Shelf } from './artifact-shelf.ts'
import { validFolder } from './model.ts'

export interface ArtifactSources {
  project: WorkProject
  projects: WorkProject[]
  finished: FinishedGroup[]
  reviews: ReviewListItem[]
  reports: Report[]
  runs: ProofRunSummary[]
  decided: DecidedChange[]
  merged: YoloMerge[]
  guide: RunGuide | null
}

type Target = { type: 'review'; id: string; head: string } | { type: 'proof'; id: string } | { type: 'report'; report: Report }
export interface Artifact {
  id: string
  title: string
  kind: string
  source: string
  version: string
  at?: string
  status: string
  needsReview?: boolean
  location?: string
  pull?: string
  details?: [string, string][]
  markdown?: string
  target?: Target
  local?: LocalArtifact
  table?: string
  note?: string
  detached?: boolean
}

/** Only Work's own unique checkout, never a path guessed from the shared discovery folder. */
export function projectRoot(work: unknown, slug: string): string | null {
  if (!work || typeof work !== 'object' || !('projects' in work) || !Array.isArray(work.projects)) return null
  const matches = work.projects.filter(row => row?.slug === slug)
  const row = matches[0]
  return matches.length === 1 && row.state === 'chosen' && typeof row.path === 'string' && row.path.startsWith('/') && validFolder(row.path, '') ? row.path : null
}

function unique<T extends { id: string }>(records: T[]) {
  const byId = new Map<string, T | null>()
  for (const row of records) byId.set(row.id, byId.has(row.id) ? null : row)
  return byId
}

const details = (...entries: [string, string | undefined | null][]): [string, string][] =>
  entries.flatMap(([label, value]) => value ? [[label, scrubText(value)] as [string, string]] : [])
const revision = (value?: string | null) => value && /^[a-f0-9]{6,64}$/i.test(value) ? value : undefined
const excerpt = (body: string) => scrubText(body.slice(0, 32000)) + (body.length > 32000 ? '\n\n… Preview shortened. Open the source for the rest.' : '')
const changeId = (slug: string, item: string) => reviewIdOf({ kind: 'change', slug, item })

/** The review queue also contains unprepared requests. Only finished, unambiguous snapshots are outputs. */
function readyReviews({ project, reviews }: ArtifactSources, repo?: string) {
  const found = new Map<string, ReviewListItem & { head: string }>()
  for (const row of unique(reviews).values()) {
    if (!row || row.state !== 'ready' || row.outdated || !row.head || !/^[a-f0-9]{40}$/.test(row.head)) continue
    if (row.comparison && row.comparison !== 'pending') continue
    const target = targetOfReviewId(row.id)
    if (!target || target.kind !== row.kind || reviewIdOf(target) !== row.id) continue
    if (target.kind === 'change' ? target.slug !== project.slug || row.project !== project.slug
      : !repo || target.host || row.project.toLowerCase() !== repo || `${target.owner}/${target.repo}` !== repo) continue
    found.set(row.id, { ...row, head: row.head })
  }
  return found
}

function codeOutputs(sources: ArtifactSources, add: (row: Artifact) => void) {
  const { project: { slug }, finished, guide, decided, merged } = sources
  const repo = sources.project.repo?.toLowerCase()
  const uniqueRepo = repo && sources.projects.filter(p => p.state === 'chosen' && p.repo?.toLowerCase() === repo).length === 1 ? repo : undefined
  const reviews = readyReviews(sources, uniqueRepo)
  const recorded = new Set<string>()
  for (const group of finished) for (const change of group.changes) {
    if (change.slug !== slug) continue
    const id = changeId(slug, change.item)
    if (recorded.has(id)) continue
    recorded.add(id)
    const candidate = change.pr && targetOfReviewId(change.pr)
    const pull = candidate && candidate.kind === 'pull' && !candidate.host && `${candidate.owner}/${candidate.repo}` === uniqueRepo ? candidate : null
    const pullId = pull && reviewIdOf(pull)
    const direct = reviews.get(id)
    const review = direct ?? (pullId ? reviews.get(pullId) : undefined)
    reviews.delete(id)
    if (pullId) reviews.delete(pullId)
    const target = review && review.head === change.head ? { type: 'review' as const, id: review.id, head: review.head } : undefined
    add({ id, kind: group.name === 'left' ? 'Handoff' : 'Change', title: scrubText(change.title), source: 'Work · Finished',
      version: revision(change.head) ?? change.at ?? 'Unversioned', at: change.at, status: group.heading, needsReview: true, target,
      location: change.branch ? scrubText(change.branch) : undefined, pull: pull ? pullUrl(pull) ?? undefined : undefined,
      details: details(['What changed', change.about], ['Left for you', change.left], ['Why it’s waiting', change.reason],
        ['Scope', change.size && `${change.size.files} files · ${change.size.lines} lines`], ['Checks reported', change.proof], ['Proof check', change.proofCheck?.line],
        ['Review', review && !target ? 'Prepared for a different commit. Check Work for the current diff.' : change.review], ['Work item', change.item]) })
  }
  // The merge ledger can add a deployment observation to the same merge, not a second release.
  const mergeId = (row: DecidedChange | YoloMerge) => `merge:${row.item}:${revision(row.head) ?? row.at}`
  const ledger = new Map(merged.map(m => [mergeId(m), m]))
  const history = decided.filter(d => d.slug === slug && d.outcome !== 'declined')
  for (const record of [...history, ...merged]) {
    const id = mergeId(record)
    if (recorded.has(id)) continue
    recorded.add(id)
    const head = revision(record.head)
    const receipt = head ? ledger.get(id) : undefined
    const review = reviews.get(changeId(slug, record.item))
    if (review && review.head === head) reviews.delete(review.id)
    add({ id, title: scrubText(record.title), kind: 'Change', source: 'Work · Merges', version: head ?? record.at, at: record.at,
      status: receipt?.held === false ? 'Merged · Regression' : 'Merged', needsReview: receipt?.held === false,
      details: details(['Work item', record.item], ['Merged by', 'outcome' in record && record.outcome === 'merged-by-you' ? 'Your approval' : 'Hobkin'],
        ['Sent back', 'sentBack' in record ? `${record.sentBack} times` : undefined], ['Deployment record', receipt?.deploy]),
      target: review && review.head === head ? { type: 'review', id: review.id, head } : undefined })
  }
  for (const { id, title, head, lines, readyAt, preparedAt, updatedAt } of reviews.values()) {
    add({ id, kind: 'Review', title: scrubText(title), source: 'Change Review', status: 'Prepared', version: head,
      at: readyAt ?? preparedAt ?? updatedAt, details: details(['Review ID', id], ['Changed lines', lines?.toString()]), target: { type: 'review', id, head } })
  }
  if (guide?.slug === slug && guide.text?.trim()) {
    add({ id: 'guide', kind: 'Document', title: 'Run guide', source: 'Work · Run guide', location: `work/${slug}/run-guide.md`,
      version: [revision(guide.commit), guide.writtenAt].filter(Boolean).join(' · ') || 'Unversioned', at: guide.writtenAt ?? undefined, status: 'Markdown',
      details: details(['Written from', guide.sources.join(' · ')], ['Last attempt', guide.lastRun && `${guide.lastRun.at} · ${guide.lastRun.worked ? 'Worked' : 'Did not finish'}`]),
      markdown: excerpt(guide.text) })
  }
}

function proofOutputs({ project, runs }: ArtifactSources, add: (row: Artifact) => void) {
  const known = unique(runs)
  const represented = new Set<string>()
  const evidence = (run: ProofRunSummary) => `${run.tool} · ${run.stats.distinct} states · ${run.counts ? 'Counts as evidence' : 'Not confirmed as evidence'}`
  const proof = (id: string): Target | undefined => /^[A-Za-z0-9][A-Za-z0-9._-]{0,80}$/.test(id) ? { type: 'proof', id } : undefined
  for (const fact of project.models ?? []) {
    const run = fact.run ? known.get(fact.run) : undefined
    const matches = run && run.project === project.slug && run.spec === fact.spec && run.outcome !== 'checking'
    const trusted = fact.run && (run === undefined || matches) ? fact.run : undefined
    if (trusted) represented.add(trusted)
    add({ id: `model:${fact.spec}`, title: scrubText(fact.spec.split('/').at(-1) || fact.spec), kind: 'Spec', source: 'Work · Default branch',
      version: trusted ?? 'Default branch', at: matches ? run.finished : undefined, status: fact.state, needsReview: fact.state !== 'holds',
      location: scrubText(fact.spec), target: trusted ? proof(trusted) : undefined,
      details: details(['Check', fact.line], ['Why', fact.why], ['Evidence', matches ? evidence(run) : null], ['Commit checked', matches ? revision(run.head) : null]) })
  }
  for (const run of known.values()) {
    if (!run || run.project !== project.slug || represented.has(run.id) || run.outcome === 'checking' || run.outcome === 'stopped') continue
    add({ id: `proof:${run.id}`, title: scrubText(run.spec.split('/').at(-1) || run.spec), kind: 'Proof', source: 'Proofs · Recent runs',
      version: revision(run.head) ?? run.id, at: run.finished, status: run.outcome, needsReview: run.outcome !== 'holds' || !run.counts,
      location: scrubText(run.spec), target: proof(run.id), details: details(['Run', run.id], ['Evidence', evidence(run)], ['Broken rule', run.broken], ['Work item', run.item]) })
  }
}

export function artifactRows(sources: ArtifactSources, shelf: Shelf): Artifact[] {
  const { project, reports } = sources
  if (project.state !== 'chosen') return []
  const notes = new Map(shelf.notes.map(n => [noteKey(n), n]))
  const rows = new Map<string, Artifact>()
  const add = (row: Artifact) => {
    const key = noteKey(row)
    rows.set(row.id, { ...row, note: notes.get(key)?.text })
    notes.delete(key)
  }
  if (project.kind !== 'goal') {
    codeOutputs(sources, add)
    proofOutputs(sources, add)
  }
  for (const report of unique(reports).values()) {
    if (!report || report.scheduleId !== `work.${project.slug}.do` || report.outcome !== 'completed' || !report.body.trim()) continue
    const triage = triageOf(report)
    if (triage?.level === 'nothing') continue
    add({ id: `report:${report.id}`, kind: 'Report', title: scrubText(report.title), source: 'Reports · Work done', version: report.at ?? report.id,
      at: report.at, status: triage?.level ?? 'Completed', needsReview: triage?.level === 'blocked' || triage?.level === 'critical',
      markdown: excerpt(report.body), target: { type: 'report', report } })
  }
  for (const item of shelf.items) {
    const current = item.editions.at(-1)!
    add({ id: `local:${item.id}`, kind: fileKind(current.location), title: current.title, source: 'Local', version: `v${item.editions.length}${current.label ? ` · ${current.label}` : ''}`,
      at: current.at, status: current.reviewed ? 'Reviewed locally' : 'For review', needsReview: !current.reviewed, location: current.location, markdown: current.body, local: item })
  }
  for (const table of shelf.tables) add({ id: `table:${table.id}`, kind: 'Table', title: table.name, source: 'Local', version: 'Working copy',
    status: `${table.rows.length} rows`, table: table.id, details: details(['Columns', table.fields.map(f => f.name).join(' · ')]) })
  for (const note of notes.values()) {
    const key = noteKey(note)
    rows.set(`note:${key}`, { ...note, kind: 'Note', title: rows.get(note.id)?.title ?? scrubText(note.id), source: 'Local', status: 'Earlier source', note: note.text, detached: true })
  }
  return [...rows.values()].sort((a, b) => (Date.parse(b.at ?? '') || 0) - (Date.parse(a.at ?? '') || 0))
}

export function filterArtifacts(rows: Artifact[], query: string, kind: string, scope: string) {
  const words = query.toLowerCase().trim().split(/\s+/).filter(Boolean)
  return rows.filter(row => {
    if ((kind && row.kind !== kind) || (scope === 'review' && !row.needsReview) || (scope === 'local' && row.source !== 'Local' && !row.note)) return false
    if (!words.length) return true
    const text = [row.title, row.kind, row.source, row.version, row.location, row.pull, row.status, row.markdown, row.note, ...(row.details?.flat() ?? [])].join(' ').toLowerCase()
    return words.every(word => text.includes(word))
  })
}
