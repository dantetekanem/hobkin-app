import { ArrowUpRight, GitPullRequest, Link2, MessageCircle, Send, Users } from 'lucide-react'
import { useState } from 'react'
import type { ReviewList } from '#shared/review/status.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { resolveAgentOpenTarget } from '@/app/agent-open-target.ts'
import { useView } from '@/app/view-store.ts'
import { useRunningAgents } from '@/app/running-agents.ts'
import { AgentHood } from '@/components/Mark.tsx'
import { Button } from '@/components/ui/button.tsx'
import { hostStore, useHost, useWork } from '@/lib/host/index.ts'
import { hueOf } from '@/lib/host/frame.ts'
import { useAgentImages } from '../work/agent-images.ts'
import { trackedProjects } from '../work/projects.ts'
import { openPreparedReviewFor } from '../review/review-journey-drive.ts'
import { folderOf, handoff, inFolder, type Item, type Project } from './model.ts'
import { preparedHead, projectReviews, stageHandoff } from './connections.ts'

interface Props {
  project: Project
  onSave: (next: Project) => void
  onClose: () => void
}
const field = 'min-w-0 max-w-full truncate rounded-lg border border-input bg-surface px-3 py-2 text-[13px]'

export function WorkConnection({ project, reviews, onSave, onClose }: Props & { reviews: ReviewList | null }) {
  const choices = trackedProjects(useWork()?.projects ?? [])
  const linked = choices.find(w => w.slug === project.work)
  const [problem, setProblem] = useState('')
  const home = useHost(s => s.home)
  const epoch = useHost(s => s.epoch)
  const all = reviews?.reviews ?? []
  const matching = linked ? projectReviews(all, linked) : []
  return <section className="flex flex-col gap-3 border-t pt-5">
    <div className="flex flex-wrap items-center gap-3">
      <h3 className="mr-auto font-heading text-lg font-semibold">Work &amp; code reviews</h3>
      {choices.length > 0 && <select className={field} aria-label="Connected Work project" value={linked?.slug ?? ''} onChange={e => onSave({ ...project, work: e.target.value })}>
        <option value="">Link a Work project…</option>
        {choices.map(w => <option key={w.slug} value={w.slug}>{w.name}</option>)}
      </select>}
    </div>
    {!linked ? <p className="text-muted-foreground">{choices.length ? 'Link an existing project to see its agents and prepared reviews. This only changes your local board.' : 'No tracked Work projects available. Close Projects to add one in Work.'}</p> : <>
      <div className="flex flex-wrap items-center justify-between gap-2 text-muted-foreground">
        <span>{linked.name} · {linked.open} open · {matching.length} reviews</span>
        <Button variant="secondary" onClick={() => { onClose(); useView.getState().openProject(linked.slug) }}>Open in Work <ArrowUpRight /></Button>
      </div>
      {matching.map(row => {
        const head = preparedHead(row, all)
        return <div key={row.id} className="flex items-center gap-3 py-1">
          <GitPullRequest size={16} /><span className="min-w-0 flex-1 truncate">{row.title}</span>
          {head && home ? <Button size="sm" variant="outline" onClick={() => {
            const opened = openPreparedReviewFor(home, row.id, head, () => hostStore.getState().epoch === epoch)
            if (opened) onClose()
            else setProblem('That review is no longer available here. Open it from Work.')
          }}>Read {head.slice(0, 8)} <ArrowUpRight /></Button> : <span className="text-[13px] text-muted-foreground">{row.outdated ? 'Outdated' : row.state}</span>}
        </div>
      })}
      {problem && <p role="alert">{problem}</p>}
    </>}
  </section>
}

export function Agents({ project, resolved, item, onSave, onClose }: Props & { item?: Item; resolved?: string }) {
  const home = useHost(s => s.home)
  const epoch = useHost(s => s.epoch)
  const durable = useHost(s => s.snapshot.hobkins)?.filter(h => !h.machine) ?? []
  const workers = useRunningAgents().filter(a => home && project.work && a.kind === 'work' && a.project === project.work)
  const [target, setTarget] = useState('')
  const [peer, setPeer] = useState('')
  const [targetItem, setTargetItem] = useState(item?.id)
  const [problem, setProblem] = useState('')
  const folder = folderOf(project)
  const fromFolder = (cwd: string) => inFolder(cwd, resolved || folder)
  const linked = durable.filter(h => fromFolder(h.cwd) || project.agents.includes(h.id))
  const others = durable.filter(h => !linked.includes(h))
  const recipient = linked.find(h => h.id === target)
  const contact = linked.find(h => h.id === peer && h !== recipient)
  const chosen = project.items.find(i => i.id === targetItem)
  const text = [chosen ? handoff(project, chosen) : `Project: ${project.name} (${folder})`, contact && `Project contact: ${contact.title} (${contact.id})`].filter(Boolean).join('\n')
  const open = (id: string, draft?: string) => {
    const now = hostStore.getState()
    const target = resolveAgentOpenTarget(now.snapshot, id)
    if (now.home !== home || now.epoch !== epoch || now.link !== 'open' || !now.snapshotReady || target?.id !== id) {
      setProblem('That agent is no longer available. Check the connection or choose another agent.')
      return
    }
    if (draft && !stageHandoff(id, draft, !useAgentImages.getState().trays[id]?.length)) {
      setProblem('That chat already has a draft or images. Open it to finish your message first.')
      return
    }
    onClose()
    useView.getState().openAgentCanvas(id)
  }
  const stage = () => {
    if (!recipient) return
    const present = hostStore.getState().snapshot.hobkins?.some(h => !h.machine && h.id === recipient.id && h.createdAt === recipient.createdAt && h.cwd === recipient.cwd)
    if (!present) { setProblem('That agent changed. Choose the recipient again.'); return }
    open(hobkinAgentId(recipient.id), text)
  }
  return <div className="min-h-0 flex-1 overflow-auto p-6">
    <div className="mx-auto flex max-w-4xl flex-col gap-6">
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="mr-auto flex items-center gap-2 font-heading text-lg font-semibold"><Users size={20} />Project agents · {linked.length + workers.length}</h2>
        {!!others.length && <select value="" className={field} aria-label="Link an agent" onChange={e => {
          const id = e.target.value
          if (id) { onSave({ ...project, agents: [...project.agents, id] }); setTarget(id) }
        }}><option value="">Link an agent…</option>{others.map(h => <option key={h.id} value={h.id}>{h.title} · {h.id}</option>)}</select>}
      </div>
      <p className="-mt-3 text-[13px] text-muted-foreground">Agents working in this folder and the linked Work project appear here automatically. Linking a chat doesn’t send it anything.</p>
      {!linked.length && !workers.length && <p className="rounded-xl bg-tone-1 p-5">{others.length ? 'Link an existing agent to prepare a handoff.' : 'No local agents available. Start one in this folder to see it here.'}</p>}
      <ul className="divide-y">
        {linked.map(h => <li key={h.id} className="flex flex-wrap items-center gap-3 py-3">
          <AgentHood hue={hueOf(h.id)} mood={h.state === 'working' ? 'working' : 'idle'} working={h.state === 'working'} size={32} />
          <button className="min-w-36 flex-1 truncate text-left font-medium hover:underline" onClick={() => open(hobkinAgentId(h.id))}>{h.title}<span className="block text-[12px] font-normal text-muted-foreground">{h.state} · {fromFolder(h.cwd) ? 'In folder' : 'Linked'} · {h.id}</span></button>
          {!fromFolder(h.cwd) && <Button size="sm" variant="ghost" onClick={() => onSave({ ...project, agents: project.agents.filter(id => id !== h.id) })}>Unlink</Button>}
          <Button size="sm" variant="secondary" onClick={() => open(hobkinAgentId(h.id))}><MessageCircle />Chat</Button>
        </li>)}
        {workers.map(a => <li key={a.id} className="flex items-center gap-3 py-3"><AgentHood hue={a.hue} mood={a.mood} size={32} />
          <button className="truncate text-left hover:underline" onClick={() => open(a.id)}>{a.title}<span className="block text-[12px] text-muted-foreground">Work · {a.doing}</span></button>
        </li>)}
      </ul>
      {!!linked.length && <section className="flex flex-col gap-3 rounded-xl bg-surface p-5">
        <h3 className="flex items-center gap-2 font-heading text-lg font-semibold"><Link2 size={18} />Handoff</h3>
        <div className="flex flex-wrap gap-2">
          <select className={field} aria-label="Handoff material" value={chosen?.id ?? ''} onChange={e => setTargetItem(e.target.value)}>
            <option value="">Project only</option>{project.items.map(i => <option key={i.id} value={i.id}>{i.title}</option>)}
          </select>
          <select className={field} aria-label="Recipient" value={recipient?.id ?? ''} onChange={e => { setTarget(e.target.value); setProblem('') }}>
            <option value="">To agent…</option>{linked.map(h => <option value={h.id} key={h.id}>{h.title}</option>)}
          </select>
          {linked.length > 1 && <select className={field} aria-label="Introduce another agent" value={contact?.id ?? ''} onChange={e => setPeer(e.target.value)}>
            <option value="">Introduce a teammate…</option>{linked.map(h => h !== recipient && <option value={h.id} key={h.id}>{h.title}</option>)}
          </select>}
        </div>
        <p className="max-h-56 overflow-auto text-[13px] break-words whitespace-pre-wrap select-text">{text}</p>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t pt-3">
          <p className="text-[13px] text-muted-foreground">Edit in chat. Nothing sends until you press Send.</p>
          <Button disabled={!recipient} onClick={stage}><Send />Open draft</Button>
        </div>
      </section>}
      {problem && <p role="alert" className="text-destructive">{problem}</p>}
    </div>
  </div>
}
