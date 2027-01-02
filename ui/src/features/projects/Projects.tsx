import { Dialog } from '@base-ui/react/dialog'
import { ArrowLeft, ChevronDown, Database, Film, FolderKanban, FolderPlus, GitBranch, Images, ListChecks, Plus, Users, Waypoints, X } from 'lucide-react'
import { lazy, memo, Suspense, useCallback, useEffect, useMemo, useState, type RefObject } from 'react'
import type { ReviewList } from '#shared/review/status.ts'
import type { WorkState } from '#shared/protocol/work.ts'
import { trackedProjects } from '../work/projects.ts'
import { ArtifactDesk, artifactReads } from './ArtifactDesk.tsx'
import { projectRoot } from './artifacts.ts'
import { shelfKey } from './artifact-shelf.ts'
import { Button } from '@/components/ui/button.tsx'
import { runCommand, useHost } from '@/lib/host/index.ts'
import { exampleStudio } from './hushlings.ts'
import { addLink, decodeProjects, folderOf, type Project } from './model.ts'
import { Agents } from './Connections.tsx'
import { MaterialEditor, ProjectEditor } from './Editors.tsx'
import { History, Library, Reviews } from './Library.tsx'
import { Studio, Thumbnail } from './Studio.tsx'
import { Tables } from './Tables.tsx'

const ProjectMap = lazy(() => import('./ProjectMap.tsx').then(module => ({ default: module.ProjectMap })))
const pages = [
  ['Storyboard', Film], ['Library', Images], ['Canvas', Waypoints], ['Data', Database],
  ['Reviews', ListChecks], ['Agents', Users], ['History', GitBranch],
] as const
type Page = typeof pages[number][0]
interface PreviewProps { reviews: ReviewList | null; onClose: () => void }

interface WorkPreview {
  work?: Pick<WorkState, 'projects' | 'finished'> | null
  preferred?: string | null
}

export default memo(function ProjectsPreview({ work, preferred, reviews, onClose, returnTo }: PreviewProps & WorkPreview & { returnTo: RefObject<HTMLButtonElement | null> }) {
  const home = useHost(state => state.home)
  const epoch = useHost(state => state.epoch)
  const live = useHost(state => state.link === 'open' && state.snapshotReady && state.snapshot.connection === 'connected')
  return <Dialog.Root open onOpenChange={open => { if (!open) onClose() }}>
    <Dialog.Portal>
      <Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-md" />
      <Dialog.Popup data-ui-drive-overlay="dialog" finalFocus={returnTo} className="@container fixed inset-2 z-50 flex min-h-0 flex-col overflow-hidden rounded-[26px] bg-background shadow-float outline-none sm:inset-4">
        <Workspace key={JSON.stringify([home, epoch])} home={home ?? 'sample'} epoch={epoch} initial={exampleStudio}
          work={live && home ? work : null} preferred={preferred} reviews={live && home ? reviews : null} onClose={onClose} />
      </Dialog.Popup>
    </Dialog.Portal>
  </Dialog.Root>
})

function readShelf(key: string, initial: Project) {
  try {
    const raw = window.localStorage.getItem(key)
    return { projects: raw ? decodeProjects(raw) : [initial], problem: '' }
  } catch {
    return { projects: [initial], problem: 'Couldn’t read your saved projects. Showing a temporary example without overwriting them.' }
  }
}

/** Window-local prototype. Files and existing Work records are references, never persisted contents. */
export function Workspace({ home, epoch = 0, initial, work, preferred, reviews, onClose }: PreviewProps & WorkPreview & { home: string; epoch?: number; initial: Project }) {
  const key = `hobkin.projects.preview.v1:${home}`
  const [{ projects, problem }, setShelf] = useState(() => readShelf(key, initial))
  const [reads] = useState(artifactReads)
  const roster = useMemo(() => trackedProjects(work?.projects ?? []), [work?.projects])
  const [remembered] = useState(() => {
    try { return window.localStorage.getItem(`${key}:selection`) } catch { return null }
  })
  const [choice, setChoice] = useState<string | null>(null)
  // Wait for the first real roster before choosing. Later removals must never auto-open a
  // different project (or load the study's artwork) underneath the user's editor.
  if (choice === null && (work !== null || home === 'sample')) {
    const start = roster.find(p => p.slug === preferred)
    const known = roster.some(p => `work:${p.slug}` === remembered) || projects.some(p => `local:${p.id}` === remembered)
    const fallback = roster.length ? `work:${roster[0]!.slug}` : `local:${projects[0]!.id}`
    setChoice(start ? `work:${start.slug}` : known && remembered ? remembered : fallback)
  }
  const select = (value: string) => {
    setChoice(value)
    try { window.localStorage.setItem(`${key}:selection`, value) } catch { /* Selection is optional. */ }
  }
  const project = projects.find(p => `local:${p.id}` === choice)
  const tracked = roster.find(p => `work:${p.slug}` === choice)
  const snapshot = useHost(state => state.snapshot.work)
  const root = useMemo(() => tracked ? projectRoot(snapshot, tracked.slug) : null, [snapshot, tracked])
  const folder = project ? folderOf(project) : root ?? tracked?.repo ?? tracked?.slug
  const [adding, setAdding] = useState(false)
  const choose = (next: Project) => {
    const updated = [next, ...projects.filter(p => p.id !== next.id)]
    let warning = problem
    if (!warning) {
      try { window.localStorage.setItem(key, JSON.stringify(updated)) }
      catch { warning = 'Local storage is unavailable or full. New changes will be lost when you close Projects.' }
    }
    if (`local:${next.id}` !== choice) select(`local:${next.id}`)
    setShelf({ projects: updated, problem: warning })
  }
  return <>
    <header className="flex shrink-0 items-center gap-1.5 border-b px-3 py-3 @min-[480px]:gap-3 @min-[800px]:px-6">
      <Dialog.Title className="flex shrink-0 items-center gap-2 font-heading text-[16px] font-semibold tracking-tight"><FolderKanban size={19} /> Projects</Dialog.Title>
      <span className="hidden rounded-full border px-2 py-0.5 font-mono text-[10px] tracking-wide text-muted-foreground uppercase @min-[640px]:inline">Local preview</span>
      <span aria-hidden="true" className="text-border-strong">/</span>
      <label className="relative flex min-w-0 max-w-[42%] items-center">
        <select aria-label="Current project" value={choice && (tracked || project) ? choice : ''} onChange={e => select(e.target.value)}
          className="h-8 min-w-0 cursor-pointer appearance-none truncate rounded-full bg-tone-1 pr-8 pl-3 font-heading font-medium">
          {!tracked && !project && <option disabled value="">Choose a project</option>}
          {!!roster.length && <optgroup label={`Tracked by Work · ${roster.length}`}>
            {roster.map(p => <option key={p.slug} value={`work:${p.slug}`}>{p.name}{p.paused ? ' · Paused' : ''}</option>)}
          </optgroup>}
          <optgroup label="Local studios">
            {projects.map(p => <option key={p.id} value={`local:${p.id}`}>{p.name}{p.id === exampleStudio.id ? ' · Study' : ''}</option>)}
          </optgroup>
        </select>
        <ChevronDown aria-hidden="true" size={15} className="pointer-events-none absolute right-2.5" />
      </label>
      <Button size="icon" variant="ghost" title="New local project" aria-label="New local project" onClick={() => setAdding(true)}><FolderPlus /></Button>
      <span className="ml-auto hidden min-w-0 truncate font-mono text-[11px] text-muted-foreground select-text @min-[800px]:block" title={folder}>{folder}</span>
      <Button variant="ghost" size="icon" className="ml-auto @min-[800px]:ml-0" aria-label="Close Projects" title="Close Projects" onClick={onClose}><X /></Button>
    </header>
    {project && problem && <p className="bg-tone-1 px-5 py-2 text-destructive" role="alert">{problem}</p>}
    {tracked && work ? <ArtifactDesk key={shelfKey(home, tracked, root)} home={home} epoch={epoch} root={root} project={tracked}
      projects={roster} finished={work.finished} reviews={reviews} reads={reads} onClose={onClose} />
      : project ? <>
        {!roster.length && <p className="border-b px-5 py-2 text-[13px] text-muted-foreground" role="status">{work ? 'No projects tracked by Work.' : 'Work is unavailable.'} Showing local studios only.</p>}
        <Desk key={choice} project={project} onSave={choose} onClose={onClose} reviews={reviews} saved={!problem} />
      </> : <p role="status" className="m-auto max-w-sm p-5 text-center">{work ? 'Work no longer tracks this project. Choose another project above.' : 'Work is unavailable. You can still choose a local studio above.'}</p>}
    {adding && <ProjectEditor onClose={() => setAdding(false)} onCreate={next => { setAdding(false); choose(next) }} />}
  </>
}

function Desk({ project, onSave, onClose, reviews, saved }: PreviewProps & { project: Project; onSave: (project: Project) => void; saved: boolean }) {
  const [page, setPage] = useState<Page>(project.board.length ? 'Storyboard' : 'Library')
  const [selected, setSelected] = useState(project.board[0] ?? project.items[0]?.id ?? '')
  const [reading, setReading] = useState(false)
  const [editor, setEditor] = useState<'edit' | 'add' | null>(null)
  // A typed or picked project is already canonical. Resolve the example's ~/ once, only when
  // matching absolute Finder paths or local agents, and never persist the expanded home.
  const home = useHost(s => s.home)
  const folder = folderOf(project)
  const [resolved, setResolved] = useState<string>()
  const needPath = page === 'Agents' || editor !== null
  useEffect(() => {
    if (!needPath || !home || resolved || !folder.startsWith('~/')) return
    let current = true
    void runCommand('work.project.look', { folder }).then(info => {
      if (current && info.folder) setResolved(info.folder)
    }, () => { /* The user can still attach relative paths and link agents by hand. */ })
    return () => { current = false }
  }, [folder, home, needPath, resolved])
  const items = useMemo(() => new Map(project.items.map(i => [i.id, i])), [project.items])
  const image = useCallback((id: string) => {
    const item = items.get(id)
    return item?.kind === 'Art' ? <Thumbnail project={project} item={item} /> : null
  }, [items, project])
  const board = page === 'Storyboard' && !reading
  const sequence = board ? project.board : [...items.keys()]
  const current = sequence.includes(selected) ? selected : sequence[0]
  const item = current ? items.get(current) : undefined
  const visit = (to: Page) => { setPage(to); setReading(false) }
  const open = (id: string) => { setSelected(id); setReading(true) }
  const add = () => setEditor('add')
  const pending = project.items.filter(i => i.decision === 'open').length
  const counts: Partial<Record<Page, number>> = { Storyboard: project.board.length, Library: items.size, Reviews: pending }
  return <div className="flex min-h-0 flex-1 flex-col @min-[1050px]:flex-row">
    <nav aria-label="Project pages" className="flex shrink-0 gap-1 overflow-x-auto border-b bg-tone-1/50 p-2 @min-[1050px]:w-48 @min-[1050px]:flex-col @min-[1050px]:border-r @min-[1050px]:border-b-0 @min-[1050px]:p-3">
      {pages.map(([name, Icon]) => <button key={name} aria-current={name === page ? 'page' : undefined} onClick={() => visit(name)}
        className="flex shrink-0 items-center gap-2.5 rounded-full px-3 py-2 font-heading text-[13.5px] font-medium text-muted-foreground hover:bg-tone-1 hover:text-foreground aria-[current=page]:bg-surface aria-[current=page]:text-foreground aria-[current=page]:shadow-panel @min-[1050px]:nth-5:mt-5">
        <Icon size={17} strokeWidth={1.8} />{name}
        {counts[name] !== undefined && <span className="ml-auto font-mono text-[11px] text-muted-foreground">{counts[name]}</span>}
      </button>)}
      {saved && <p className="mt-auto hidden px-3 pt-6 pb-2 text-[12px] leading-relaxed text-muted-foreground @min-[1050px]:block">Edits save locally. Source files stay untouched.</p>}
    </nav>
    <div className="@container flex min-h-0 min-w-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-3 px-5 pt-4 pb-3 @min-[800px]:px-6">
        {reading && <Button variant="secondary" size="icon" aria-label={`Back to ${page}`} onClick={() => setReading(false)}><ArrowLeft /></Button>}
        <h1 className="min-w-0 flex-1 truncate font-heading text-[22px] font-semibold tracking-tight">{page}</h1>
        <Button onClick={add}><Plus /> Add material</Button>
      </div>
      {reading || board ? item ? <Studio project={project} item={item} sequence={sequence}
        onSelect={id => { if (board && !project.board.includes(id)) open(id); else setSelected(id) }} onSave={onSave}
        onEdit={() => setEditor('edit')} onHistory={() => { setSelected(item.id); visit('History') }} onHandoff={() => { setSelected(item.id); visit('Agents') }} /> : (
          <div className="m-auto flex max-w-sm flex-col items-center gap-3 p-5 text-center">
            <Film size={34} strokeWidth={1.4} /><h2 className="font-heading text-xl">Start a sequence</h2>
            <p className="text-muted-foreground">Add an image, note or file, or pick material from the library and add it to the storyboard.</p>
            <Button variant="secondary" onClick={() => visit('Library')}>Open library</Button>
          </div>
        ) : <>
        {page === 'Library' && <Library project={project} onOpen={open} onAdd={add} />}
        {page === 'Reviews' && <Reviews project={project} onSave={onSave} onOpen={open} reviews={reviews} onClose={onClose} />}
        {page === 'History' && <History project={project} item={item} onSave={onSave} onOpen={open} />}
        {page === 'Agents' && <Agents project={project} resolved={resolved} item={item} onSave={onSave} onClose={onClose} />}
        {page === 'Data' && <Tables tables={project.tables} items={project.items} onChange={tables => onSave({ ...project, tables })} onOpen={open} />}
        {page === 'Canvas' && <Suspense fallback={<p className="m-auto">Opening canvas…</p>}>
          <ProjectMap items={project.items} links={project.links} selected={selected} onOpen={open}
            image={image}
            onMove={(id, position) => onSave({ ...project, items: project.items.map(i => i.id === id ? { ...i, position } : i) })}
            onLink={(from, to) => { const next = addLink(project, from, to); if (project !== next) onSave(next) }} />
        </Suspense>}
      </>}
    </div>
    {editor && <MaterialEditor project={project} resolved={resolved} item={editor === 'edit' ? item : undefined} storyboard={board} onClose={() => setEditor(null)} onSave={(next, id) => {
      onSave(next)
      setEditor(null)
      if (board && next.board.includes(id)) setSelected(id)
      else open(id)
    }} />}
  </div>
}
