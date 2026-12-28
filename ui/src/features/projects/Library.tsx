import { useMemo, useState } from 'react'
import { ArrowUpRight, Copy, GitCommitHorizontal, History as HistoryIcon, MessageCircle, Plus, Search } from 'lucide-react'
import type { ReviewList } from '#shared/review/status.ts'
import { Button } from '@/components/ui/button.tsx'
import { Input } from '@/components/ui/input.tsx'
import { useFile } from '../viewer/use-file.ts'
import { currentTake, decisionPacket, localCommits, newTake, type Item, type Project } from './model.ts'
import { decisions, kindIcon, numberOf, Thumbnail } from './Studio.tsx'
import { WorkConnection } from './Connections.tsx'

interface View {
  project: Project
  onSave: (p: Project) => void
  onOpen: (id: string) => void
}

export function Library({ project, onOpen, onAdd }: Pick<View, 'project' | 'onOpen'> & { onAdd: () => void }) {
  const [query, search] = useState('')
  const [kind, filter] = useState<'All' | Item['kind']>('All')
  const match = query.trim().toLowerCase()
  const listed = project.items.filter(i => (kind === 'All' || i.kind === kind) && (!match ||
    [i.title, i.body, i.path, ...i.comments.map(c => c.text)].some(s => s.toLowerCase().includes(match))))
  return <div className="min-h-0 flex-1 overflow-auto p-6">
    <div className="mb-6 flex flex-wrap items-center gap-2">
      {(['All', 'Art', 'Note', 'File'] as const).map(k => <Button key={k} variant={kind === k ? 'secondary' : 'ghost'} aria-pressed={kind === k} onClick={() => filter(k)}>{k === 'All' ? 'All' : k === 'Art' ? 'Concept art' : `${k}s`}</Button>)}
      <label className="relative ml-auto w-full max-w-72"><Search className="absolute top-2 left-3" size={16} /><Input aria-label="Search library" className="rounded-full pl-9" value={query} onChange={e => search(e.target.value)} placeholder="Search titles, files, comments…" /></label>
    </div>
    <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,228px),1fr))] gap-x-4 gap-y-6">
      {listed.map(item => {
        const Icon = kindIcon[item.kind]
        return <button key={item.id} onClick={() => onOpen(item.id)} className="group min-w-0 rounded-xl text-left outline-offset-4">
          <div className="relative aspect-[16/10] overflow-hidden rounded-xl bg-tone-1 group-hover:ring-2 group-hover:ring-border-strong">
            {item.kind === 'Art' ? <Thumbnail project={project} item={item} /> : <div className="flex h-full flex-col gap-3 bg-surface p-5">
              <Icon className="shrink-0 text-muted-foreground" size={22} />
              <span className="line-clamp-3 text-[15px] leading-snug break-words">{item.body || item.path}</span>
            </div>}
          </div>
          <h3 className="mt-2 truncate font-heading text-[15px] font-semibold">{item.title}</h3>
          <span className="flex items-center gap-1.5 text-[12px] text-muted-foreground">{item.kind} · {decisions[item.decision]}{item.comments.length > 0 && <><MessageCircle size={12} />{item.comments.length}</>}</span>
        </button>
      })}
      {!match && <button className="flex aspect-[16/10] items-center justify-center gap-2 self-start rounded-xl border border-dashed border-border-strong text-muted-foreground hover:bg-tone-1 hover:text-foreground" onClick={onAdd}><Plus size={18} />Add material</button>}
    </div>
    {!listed.length && match && <p role="status">No matches. <button className="underline" onClick={() => { filter('All'); search('') }}>Clear filters</button></p>}
  </div>
}

export function Reviews({ project, onOpen, onSave, onClose, reviews }: View & { reviews: ReviewList | null; onClose: () => void }) {
  const [choice, setChoice] = useState<Item['decision']>('open')
  const [copied, setCopied] = useState('')
  const listed = project.items.filter(i => i.decision === choice)
  const packet = decisionPacket(project)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(JSON.stringify(packet, null, 2))
      setCopied('Copied')
    } catch { setCopied('Copy failed') }
  }
  return <div className="min-h-0 flex-1 overflow-auto p-6">
    <div className="mx-auto flex max-w-4xl flex-col gap-5">
      <div className="flex flex-wrap gap-2">
        {(['open', 'revise', 'keep'] as const).map(value => <Button key={value} variant={choice === value ? 'secondary' : 'ghost'} aria-pressed={choice === value} onClick={() => setChoice(value)}>
          {decisions[value]} · {project.items.filter(i => i.decision === value).length}
        </Button>)}
        <Button variant="outline" className="ml-auto" disabled={!packet.decisions.length} onClick={copy} title="Copy the latest decisions, comments and source identifiers as JSON"><Copy />{copied || 'Copy decisions'}</Button>
      </div>
      <p className="text-[13px] text-muted-foreground">Decisions belong to the reviewed take. Open a file to check it against that version. Use Handoff to draft a request for an agent.</p>
      {listed.length ? <ul className="flex flex-col gap-1">{listed.map(i => <li key={i.id}>
        <button className="flex w-full items-center gap-4 rounded-lg p-2 text-left hover:bg-tone-1" onClick={() => onOpen(i.id)}>
          <div className="relative aspect-video w-24 shrink-0 overflow-hidden rounded-md"><Thumbnail project={project} item={i} /></div>
          <span className="min-w-0 flex-1"><span className="block truncate font-heading font-medium">{i.title}</span><span className="block truncate text-[13px] text-muted-foreground">{i.comments.at(-1)?.text || i.body || i.path}</span></span>
          <span className="font-mono text-xs text-muted-foreground">Take {numberOf(i.previous.length + 1)}</span><ArrowUpRight size={16} />
        </button>
      </li>)}</ul> : <p className="rounded-xl bg-tone-1 p-5">{choice === 'open' ? 'No takes waiting for review.' : 'No takes marked this way yet.'}</p>}
      <WorkConnection project={project} reviews={reviews} onSave={onSave} onClose={onClose} />
    </div>
  </div>
}

function GitActivity({ root }: { root: string }) {
  const state = useFile(`${root}/.git/logs/HEAD`)
  const rows = useMemo(() => state.status === 'ready' && state.file.kind === 'text' ? localCommits(state.file.text) : [], [state])
  if (state.status === 'loading') return <p role="status">Reading local activity…</p>
  if (!rows.length) return <p role="status">No local commits to show. This needs a readable Git HEAD log at the project root.</p>
  return <ol className="flex flex-col divide-y">{rows.map(({ id, title, at }, i) => <li key={`${id}-${i}`} className="flex flex-wrap items-baseline gap-3 py-2 select-text">
    <code className="text-xs">{id}</code><span className="min-w-36 flex-1 break-words">{title}</span><span className="text-xs text-muted-foreground">{new Date(at).toLocaleDateString()}</span>
  </li>)}</ol>
}

export function History({ project, item, onSave, onOpen }: View & { item?: Item }) {
  const [git, setGit] = useState(false)
  const [choice, choose] = useState(item?.id)
  const current = project.items.find(i => i.id === choice) ?? project.items[0]
  return <div className="min-h-0 flex-1 overflow-auto p-6">
    <div className="mx-auto flex max-w-3xl flex-col gap-5">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={!git ? 'secondary' : 'ghost'} aria-pressed={!git} onClick={() => setGit(false)}><HistoryIcon />Local takes</Button>
        <Button variant={git ? 'secondary' : 'ghost'} aria-pressed={git} onClick={() => setGit(true)}><GitCommitHorizontal />Git activity</Button>
      </div>
      {git ? <>
        <p className="text-[13px] text-muted-foreground">Up to 40 commits made locally in {project.root}, across branches and folders. This is the repository’s HEAD log, not the history of a single folder.</p>
        <GitActivity root={project.root} />
      </> : current ? <>
        <select aria-label="History for" className="rounded-lg border border-input p-2" value={current.id} onChange={e => choose(e.target.value)}>{project.items.map(i => <option value={i.id} key={i.id}>{i.title}</option>)}</select>
        <p className="text-[13px] text-muted-foreground">Takes keep notes, paths and feedback, not copies of files. Restoring makes a new take ready for review. Git stays untouched.</p>
        <ol className="flex flex-col gap-3">{[currentTake(current), ...current.previous.toReversed()].map((take, index) => <li key={current.previous.length - index} className="flex flex-col gap-2 rounded-xl bg-surface p-5">
          <div className="flex flex-wrap items-center gap-3">
            <span className="eyebrow">Take {numberOf(current.previous.length + 1 - index)}</span>
            <span className="text-xs text-muted-foreground">{decisions[take.decision]} · {take.at ? new Date(take.at).toLocaleString() : 'Example'}</span>
            <Button className="ml-auto" variant="outline" size="sm" onClick={() => {
              if (index) onSave({ ...project, items: project.items.map(i => i.id === current.id ? newTake(i, take, Date.now()) : i) })
              onOpen(current.id)
            }}>{index ? 'Restore as new take' : 'Open'}</Button>
          </div>
          <h3 className="font-heading font-semibold">{take.title}</h3>
          {take.path && <code className="text-xs break-words text-muted-foreground select-text" title={take.stamp}>{take.path}{take.stamp && ` · ${take.stamp.slice(0, 12)}`}</code>}
          <p className="break-words whitespace-pre-wrap select-text">{take.body}</p>
          {take.comments.map((c, index) => <p key={index} className="border-l-2 pl-3 text-[13px] break-words text-muted-foreground">{c.text}</p>)}
        </li>)}</ol>
      </> : <p>Add a note, file or image to start its history.</p>}
    </div>
  </div>
}
