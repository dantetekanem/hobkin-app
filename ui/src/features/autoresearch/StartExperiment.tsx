import { useEffect, useRef, useState } from 'react'
import { experimentGoal, type ExperimentStartAction } from 'hobkin/src/cli/experiment-start-contract.mjs'
import { experimentForms } from './experiment-window.ts'
import { experimentRequest } from 'hobkin/src/cli/experiment-proposal.mjs'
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
  let experiment: { project: string; task: string; worktree?: string } | null = null
  try { experiment = experimentRequest(turn.reply) } catch { return null }
  const suggestion = experiment ?? (turn.reply ? projectSuggestion(turn.reply) : null)
  const firstGoal = turns.find(item => !item.from || item.from.kind === 'user')?.asked ?? ''
  return <ExperimentForm key={turn.run} id={hobkin.id} fromRun={turn.run} projects={unique} initialProject={suggestion?.project ?? ''} initialGoal={(suggestion?.task ?? firstGoal).slice(0, PROJECT_TASK_MAX)} worktree={experiment?.worktree} />
}

function ExperimentForm({ id, fromRun, projects, initialProject, initialGoal, worktree }: { id: string; fromRun: string; projects: RegisteredProject[]; initialProject: string; initialGoal: string; worktree?: string }) {
  const [preview, setPreview] = useState<{ project: string; task: string; cwd: string; revision: string; pin: string; worktree?: string; ownerCurrent?: () => boolean } | null>(null)
  const form = useRef<HTMLDetailsElement>(null)
  const edits = useRef(0)
  const [project, setProject] = useState(initialProject)
  const [goal, setGoal] = useState(initialGoal)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const selected = projects.some(item => item.slug === project) ? project : ''
  const task = preview ? goal : goal.trim()
  const canStart = !busy && !!selected && experimentGoal(task) && (!preview?.ownerCurrent || preview.ownerCurrent())
  const chosenWorktree = preview?.worktree ?? worktree
  const availableKey=JSON.stringify(projects.map(({slug,path})=>[slug,path]))
  useEffect(() => {
    const node = form.current
    if (!node) return
    const lens = { stage: async (action: ExperimentStartAction, mayAct: () => boolean, ownerCurrent?: () => boolean) => {
      if (busy || !mayAct() || action.target !== `durable:${id}` || action.fromRun !== fromRun || !projects.some(row => row.slug === action.project)) return null
      const edit = edits.current
      try {
        const result = await runCommand('hobkin.prepareExperiment', { id, fromRun, project: action.project, task: action.task, ...(action.worktree || worktree ? { worktree: action.worktree ?? worktree } : {}) })
        if (!mayAct() || form.current !== node || edits.current !== edit || experimentForms.get(node) !== lens) return null
        setProject(action.project); setGoal(action.task); setPreview({ ...result, project: action.project, task: action.task, ownerCurrent }); setProblem(null)
        node.open = true
        return { fromRun, project: action.project, cwd: result.cwd, revision: result.revision }
      } catch { return null }
    } }
    experimentForms.set(node, lens)
    return () => { if (experimentForms.get(node) === lens) experimentForms.delete(node) }
  }, [id, fromRun, availableKey, worktree, busy])
  const start = async () => {
    if (!canStart || preview?.ownerCurrent && !preview.ownerCurrent()) return
    edits.current++
    setBusy(true)
    setProblem(null)
    try { await runCommand('hobkin.startExperiment', { id, fromRun, project: selected, task, ...(chosenWorktree ? { worktree: chosenWorktree } : {}), ...(preview ? { checkoutPin: preview.pin } : {}) }) }
    catch (error) { setProblem(error instanceof Error ? error.message : String(error)); setBusy(false) }
  }
  return <details ref={form} open={problem || preview ? true : undefined} data-experiment-form={id} data-experiment-run={fromRun} data-experiment-checkout={preview?.cwd} data-experiment-revision={preview?.revision} aria-label="Start experiment" className="mx-[var(--page-gutter,10%)] mb-2 shrink-0 space-y-2 rounded-2xl border border-border bg-surface px-4 py-3 text-sm">
    <summary className="cursor-pointer">Start an experiment manually</summary>
    <label className="block">Project
      <select className="block w-full rounded-md border border-border bg-surface p-1" value={selected} disabled={busy || Boolean(chosenWorktree)} onChange={event => { edits.current++; setPreview(null); setProject(event.target.value) }}>
        <option value="">Choose a project</option>
        {projects.map(item => <option key={item.slug} value={item.slug}>{item.name} ({item.path})</option>)}
      </select>
    </label>
    {chosenWorktree && <p>Requested worktree: {chosenWorktree}</p>}
    {preview && <p>Checkout to review: {preview.cwd} ({preview.revision})</p>}
    <label className="block">Goal
      <textarea className="block w-full rounded-md border border-border bg-surface p-1" rows={2} maxLength={PROJECT_TASK_MAX} disabled={busy} value={goal} onChange={event => { edits.current++; setGoal(event.target.value) }} />
    </label>
    <Button type="button" size="sm" data-experiment-start="true" disabled={!canStart} onClick={() => void start()}>Start experiment</Button>
    {problem && <p role="alert" className="text-bad-fg">{problem}</p>}
  </details>
}
