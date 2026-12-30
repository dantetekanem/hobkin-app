import { ArrowLeft, ArrowUpRight, Box, ChevronDown, FileText, GitBranch, Link2, MessageSquare, Plus, Search, ShieldCheck, Table2 } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { WorkMetrics } from '#shared/protocol/metrics.ts'
import type { FinishedGroup, RunGuide, WorkProject } from '#shared/protocol/work.ts'
import type { ReviewList } from '#shared/review/status.ts'
import { useView } from '@/app/view-store.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { hostStore, runCommand, useHost } from '@/lib/host/index.ts'
import { openPublishedReport, useReports } from '../reports/store.ts'
import { openPreparedReviewFor } from '../review/review-journey-drive.ts'
import { ArtifactDetail, ArtifactEditor } from './ArtifactDetail.tsx'
import { artifactRows, filterArtifacts, projectRoot, type Artifact } from './artifacts.ts'
import { noteKey, readArtifacts, saveArtifacts, shelfKey, webAddress, type LocalArtifact, type Shelf } from './artifact-shelf.ts'
import { Tables } from './Tables.tsx'

// One preview, one connection. Never share an unscoped metrics cache across homes, poll, or
// ask each project for history. Reopening the preview refreshes these two snapshot reads.
export function artifactReads() {
  let history: Promise<WorkMetrics | null> | undefined
  const guides = new Map<string, Promise<RunGuide | null>>()
  return {
    history: () => history ??= runCommand('work.metrics', { days: 90 }).catch(() => null),
    guide(key: string, slug: string) {
      const held = guides.get(key)
      if (held) return held
      const read = runCommand('work.guide.read', { slug }).then(guide => guide.slug === slug ? guide : null, () => null)
      guides.set(key, read)
      return read
    },
  }
}

const storage = {
  getItem: (key: string) => window.localStorage.getItem(key),
  setItem: (key: string, value: string) => window.localStorage.setItem(key, value),
}
const pageSize = 40
const icon = (kind: string) => {
  switch (kind) {
    case 'Change': case 'Review': case 'Patch': return GitBranch
    case 'Proof': case 'Spec': return ShieldCheck
    case 'Table': case 'Dataset': return Table2
    case 'Document': case 'Report': case 'Handoff': return FileText
    case 'Note': return MessageSquare
    case 'Link': return Link2
    default: return Box
  }
}

interface Props {
  home: string; epoch: number; project: WorkProject; root: string | null; projects: WorkProject[]
  finished: FinishedGroup[]; reviews: ReviewList | null; reads: ReturnType<typeof artifactReads>; onClose: () => void
}

export function ArtifactDesk({ home, epoch, project, root, projects, finished, reviews, reads, onClose }: Props) {
  const { slug } = project
  const goal = project.kind === 'goal'
  const key = shelfKey(home, project, root)
  const [saved, setSaved] = useState(() => readArtifacts(storage, key))
  const { shelf } = saved
  const save = (next: Shelf) => setSaved(saveArtifacts(storage, key, saved, next))
  const [history, setHistory] = useState<WorkMetrics | null>()
  const [guide, setGuide] = useState<RunGuide | null>()
  const [query, setQuery] = useState('')
  const [kind, setKind] = useState('')
  const [scope, setScope] = useState('all')
  const [limit, setLimit] = useState(pageSize)
  const [expanded, setExpanded] = useState('')
  const [editor, setEditor] = useState<LocalArtifact | 'new' | null>(null)
  const [table, setTable] = useState<string | null>(null)
  const [error, setError] = useState('')
  const list = useRef<HTMLDivElement>(null)
  const runs = useHost(s => s.proofs?.runs)
  const merged = useHost(s => s.work?.yolo?.projects.find(p => p.slug === slug)?.merged)
  const inbox = useReports(s => s.ready && !s.sample ? s.inbox.reports : null)
  const publications = useHost(s => s.snapshot.reports)
  const reports = useMemo(() => {
    if (!inbox || !Array.isArray(publications)) return []
    const live = new Set(publications)
    return inbox.filter(report => report.scheduleId === `work.${slug}.do` && live.has(report))
  }, [inbox, publications, slug])

  useEffect(() => {
    if (goal) return
    let current = true
    void reads.history().then(value => { if (current) setHistory(value) })
    void reads.guide(key, slug).then(value => { if (current) setGuide(value) })
    return () => { current = false }
  }, [reads, key, slug, goal])

  const rows = useMemo(() => artifactRows({ project, projects, finished, reviews: reviews?.reviews ?? [], reports,
    guide: guide ?? null, runs: runs ?? [], merged: merged ?? [], decided: history?.decided ?? [] }, shelf),
  [project, projects, finished, reviews, reports, guide, runs, merged, history, shelf])
  const kinds = useMemo(() => [...new Set(rows.map(row => row.kind))].sort(), [rows])
  const filtered = useMemo(() => filterArtifacts(rows, query, kind, scope), [rows, query, kind, scope])
  const reset = () => { setQuery(''); setKind(''); setScope('all'); setLimit(pageSize); setExpanded('') }
  const reveal = (id: string) => {
    reset()
    setLimit(Math.max(pageSize, rows.findIndex(row => row.id === id) + 1))
    setExpanded(id)
    setTable(null)
    requestAnimationFrame(() => list.current?.querySelector<HTMLButtonElement>('[aria-expanded="true"]')?.focus())
  }
  const store = (item: LocalArtifact) => {
    save({ ...shelf, items: [...shelf.items.filter(i => i.id !== item.id), item] })
    if (editor) {
      setEditor(null)
      reveal(`local:${item.id}`)
    }
  }
  const note = (row: Artifact, text: string) => {
    const notes = shelf.notes.filter(n => noteKey(n) !== noteKey(row))
    if (text) notes.push({ id: row.id, version: row.version, text, at: new Date().toISOString() })
    save({ ...shelf, notes })
  }
  const here = () => {
    const host = hostStore.getState()
    return host.home === home && host.epoch === epoch && host.link === 'open' && host.snapshotReady && host.snapshot.connection === 'connected'
      && projectRoot(host.snapshot.work, slug) === root && !!host.work?.projects.some(p => p.state === 'chosen' && p.slug === slug)
  }
  const open = (source: Artifact['target'] | string) => {
    const missing = 'That source is no longer available here. Reopen Projects to refresh.'
    if (!here()) { setError(missing); return }
    if (typeof source === 'string') {
      const url = webAddress(source)
      if (url) void runCommand('system.open', { url }).catch(() => setError('Couldn’t open this website. Copy the link instead.'))
      return
    }
    if (!source) useView.getState().openProject(slug)
    else if (source.type === 'proof') useView.getState().openProofRun(source.id)
    else if (source.type === 'report') {
      if (!openPublishedReport(source.report)) { setError(missing); return }
      useView.getState().openScreen('reports')
    } else if (!openPreparedReviewFor(home, source.id, source.head, here)) { setError(missing); return }
    onClose()
  }
  const loading = !goal && (history === undefined || guide === undefined)
  const missing = [!inbox && 'reports', !goal && !reviews && 'reviews', !goal && !runs && 'recent proofs',
    !goal && history !== undefined && !history?.decided && 'merges', guide === null && 'run guide'].filter(Boolean)
  const status = goal ? `Work lists ${project.done ?? 0} completed steps. Only published reports and your local additions appear here.`
    : 'Work outputs and recent proof runs. No folder scan.'
  const need = rows.filter(row => row.needsReview).length
  return <div className="@container flex min-h-0 flex-1 flex-col">
    {saved.problem && <p role="alert" className="px-5 py-2 text-destructive">{saved.problem}</p>}
    {error && <p role="alert" className="px-5 py-2 text-destructive">{error}</p>}
    {table !== null ? <>
      <Button className="mt-3 ml-4 self-start" variant="ghost" onClick={() => setTable(null)}><ArrowLeft />Back to artifacts</Button>
      <Tables tables={shelf.tables} initial={table} items={rows.filter(row => !row.table && !row.detached).map(({ id, title }) => ({ id, title }))}
        onChange={tables => save({ ...shelf, tables })} onOpen={reveal} />
    </> : <div className="min-h-0 flex-1 overflow-auto" ref={list}>
      <div className="mx-auto flex max-w-6xl flex-col gap-4 px-4 py-5 @min-[640px]:px-8 @min-[880px]:py-7">
        <header className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="eyebrow truncate">{project.name} · {goal ? 'Goal' : 'Work'}{project.paused ? ' · Paused' : ''}</p>
            <h1 className="mt-1 font-heading text-[24px] font-semibold tracking-tight">Artifacts <span className="text-muted-foreground tabular-nums">{rows.length}</span></h1>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="ghost" onClick={() => open(undefined)}>Open in Work <ArrowUpRight /></Button>
            <Button variant="outline" onClick={() => setTable('')}><Table2 />Tables</Button>
            <Button onClick={() => setEditor('new')}><Plus />Add artifact</Button>
          </div>
        </header>
        <div className="flex flex-wrap items-center gap-2">
          <label className="relative min-w-0 grow basis-60"><Search aria-hidden="true" className="absolute top-2 left-3 text-muted-foreground" size={16} />
            <Input type="search" aria-label="Search artifacts" className="rounded-full pl-9" placeholder="Search titles, versions, checks, notes…" value={query} onInput={e => { setQuery(e.currentTarget.value); setLimit(pageSize) }} />
          </label>
          <select aria-label="Artifact type" className="h-8 rounded-full bg-tone-1 px-3 text-[13px]" value={kind} onChange={e => { setKind(e.target.value); setLimit(pageSize) }}>
            <option value="">All types</option>{kind && !kinds.includes(kind) && <option>{kind}</option>}{kinds.map(k => <option key={k}>{k}</option>)}
          </select>
          <div role="group" aria-label="Filter artifacts" className="flex flex-wrap gap-1">
            {([['all', 'All'], ['review', `Needs review · ${need}`], ['local', 'Local & noted']] as const).map(([id, label]) => <Button key={id} size="sm" variant={scope === id ? 'secondary' : 'ghost'} aria-pressed={scope === id} onClick={() => { setScope(id); setLimit(pageSize) }}>{label}</Button>)}
          </div>
        </div>
        <div role="status" className="text-[12px] leading-relaxed text-muted-foreground">
          <p>{filtered.length !== rows.length && `${filtered.length} matches. `}{status}</p>
          {loading && <p>Reading merge history and run guide…</p>}
          {!!missing.length && <p>Unavailable: {missing.join(', ')}.</p>}
          {history?.decided && <p>Merge history: {history.from} to {history.to}, up to 500 decisions across Work.{history.gaps.length > 0 ? ' Some records could not be read.' : ''}</p>}
        </div>
        {filtered.length ? <ul className="divide-y border-y">{filtered.slice(0, limit).map(row => {
          const Icon = icon(row.kind)
          const id = row.detached ? noteKey(row) : row.id
          const shown = expanded === id
          const version = /^[0-9a-f]{40,64}$/i.test(row.version) ? row.version.slice(0, 9) : row.version
          return <li key={id} className="min-w-0 py-1">
            <button aria-expanded={!!shown} className="flex w-full min-w-0 items-center gap-3 rounded-lg px-2 py-3 text-left hover:bg-tone-1 focus-visible:ring-2 focus-visible:ring-ring" onClick={() => { setError(''); setExpanded(shown ? '' : id) }}>
              <Icon aria-hidden="true" size={19} strokeWidth={1.6} className="shrink-0 text-muted-foreground" />
              <span className="min-w-0 flex-1">
                <span className="block truncate font-heading text-[15px] font-semibold">{row.title}</span>
                <span className="mt-0.5 block truncate text-xs text-muted-foreground">{row.kind} · {row.source} · {version}{row.note ? ' · Noted' : ''}</span>
                <span className="mt-1 block text-xs @min-[620px]:hidden">{row.status}</span>
              </span>
              <span className={`hidden max-w-48 truncate text-[13px] @min-[620px]:block ${row.needsReview ? 'text-warn-fg' : 'text-muted-foreground'}`}>{row.status}</span>
              <span className="hidden w-24 text-right text-xs text-muted-foreground tabular-nums @min-[780px]:block">{row.at && new Date(row.at).toLocaleDateString()}</span>
              <ChevronDown aria-hidden="true" size={16} className={shown ? 'rotate-180' : ''} />
            </button>
            {shown && <ArtifactDetail key={noteKey(row)} row={row} temporary={!!saved.problem} root={root} onOpen={open} onEdit={setEditor} onNote={value => note(row, value)} onTable={setTable}
              onReview={item => store({ ...item, editions: item.editions.map((edition, i) => i === item.editions.length - 1 ? { ...edition, reviewed: !edition.reviewed } : edition) })} />}
          </li>
        })}</ul> : !rows.length ? !loading && <div className="mx-auto my-10 max-w-sm text-center">
          <h2 className="font-heading text-lg font-medium">No artifacts here yet</h2>
          <p className="mt-2 text-[13px] leading-relaxed text-muted-foreground">No outputs in the available records. Add a document, table, release link or file reference. Queued work and running agents stay in Work.</p>
        </div> : <div className="m-auto py-8 text-center"><p>No matching artifacts.</p><Button variant="ghost" onClick={reset}>Clear filters</Button></div>}
        {limit < filtered.length && <Button variant="outline" className="self-center" onClick={() => setLimit(limit + pageSize)}>Show more · {filtered.length - limit} remaining</Button>}
      </div>
    </div>}
    {editor && <ArtifactEditor item={editor === 'new' ? undefined : editor} root={root} onSave={store} onClose={() => setEditor(null)} />}
  </div>
}
