import { useState } from 'react'
import { PROJECT_SLUG, PROJECT_TASK_MAX, projectSuggestion } from '#shared/protocol/hobkin-project.ts'
import type { HobkinSummary, HobkinTurn } from '#shared/protocol/hobkins.ts'
import { Button } from '@/components/ui/button.tsx'
import { runCommand } from '@/lib/host/client.ts'

interface RegisteredProject { slug: string; name: string; path: string; state: string; kind?: string }
function registered(value: unknown): value is RegisteredProject {
  if (!value || typeof value !== 'object') return false
  const project = value as Partial<RegisteredProject>
  return project.state === 'chosen' && project.kind !== 'goal' && typeof project.slug === 'string' && PROJECT_SLUG.test(project.slug)
    && typeof project.name === 'string' && typeof project.path === 'string' && project.path.startsWith('/')
}

export function StartExperiment({ hobkin, turns, projects }: { hobkin: HobkinSummary; turns: readonly HobkinTurn[]; projects: readonly unknown[] | undefined }) {
  const turn = turns.at(-1)
  if (hobkin.projectSessionTurn || hobkin.machine || hobkin.engine.kind === 'claude' || hobkin.engine.kind === 'antigravity' || hobkin.mode !== 'autoresearch' || hobkin.state !== 'waiting' || hobkin.run || !turn || turn.n !== hobkin.turns || turn.status !== 'completed' || (turn.from && turn.from.kind !== 'user')) return null
  const available = (projects ?? []).filter(registered)
  const unique = available.filter(project => available.filter(other => other.slug === project.slug).length === 1)
  const suggestion = turn.reply ? projectSuggestion(turn.reply) : null
  const firstGoal = turns.find(item => !item.from || item.from.kind === 'user')?.asked ?? ''
  return <ExperimentForm key={turn.run} id={hobkin.id} fromRun={turn.run} projects={unique} initialProject={suggestion?.project ?? ''} initialGoal={(suggestion?.task ?? firstGoal).slice(0, PROJECT_TASK_MAX)} />
}

function ExperimentForm({ id, fromRun, projects, initialProject, initialGoal }: { id: string; fromRun: string; projects: RegisteredProject[]; initialProject: string; initialGoal: string }) {
  const [project, setProject] = useState(initialProject)
  const [goal, setGoal] = useState(initialGoal)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const selected = projects.some(item => item.slug === project) ? project : ''
  const task = goal.trim()
  const canStart = !busy && !!selected && !!task && task.length <= PROJECT_TASK_MAX && !task.startsWith('/') && !/[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(task)
  const start = async () => {
    if (!canStart) return
    setBusy(true)
    setProblem(null)
    try { await runCommand('hobkin.startExperiment', { id, fromRun, project: selected, task }) }
    catch (error) { setProblem(error instanceof Error ? error.message : String(error)); setBusy(false) }
  }
  return <details open={problem ? true : undefined} aria-label="Start experiment" className="mx-[var(--page-gutter,10%)] mb-2 shrink-0 space-y-2 rounded-2xl border border-border bg-surface px-4 py-3 text-sm">
    <summary className="cursor-pointer">Start an experiment manually</summary>
    <label className="block">Project
      <select className="block w-full rounded-md border border-border bg-surface p-1" value={selected} disabled={busy} onChange={event => setProject(event.target.value)}>
        <option value="">Choose a project</option>
        {projects.map(item => <option key={item.slug} value={item.slug}>{item.name} ({item.path})</option>)}
      </select>
    </label>
    <label className="block">Goal
      <textarea className="block w-full rounded-md border border-border bg-surface p-1" rows={2} maxLength={PROJECT_TASK_MAX} disabled={busy} value={goal} onChange={event => setGoal(event.target.value)} />
    </label>
    <Button type="button" size="sm" disabled={!canStart} onClick={() => void start()}>Start experiment</Button>
    {problem && <p role="alert" className="text-bad-fg">{problem}</p>}
  </details>
}
