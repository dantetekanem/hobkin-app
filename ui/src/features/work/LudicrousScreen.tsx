import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { SCREEN_COLUMN, SCREEN_SCROLLER } from '@/app/screen-layout.ts'
import { useStill } from '@/app/still.ts'
import { useStops } from '@/app/stops.ts'
import { Button } from '@/components/ui/button.tsx'
import { subscribeClock } from '@/lib/clock.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHost, useLudicrous } from '@/lib/host/hooks.ts'
import { usePoolVisibility } from '@/lib/host/pool.ts'
import { ComputePicker, destinationName, packetComputeArgs, useComputeChoices } from '@/features/hobkins/delegation-machines.tsx'
import { rememberCompute } from '@/features/hobkins/last-compute.ts'
import type { MountedLaunchHint } from 'hobkin/src/cli/launch-defaults-projection.mjs'
import { cn } from '@/lib/utils.ts'
import type { LudicrousArea, LudicrousFolder, LudicrousMinute, LudicrousPlan, LudicrousRun, LudicrousState, LudicrousTierAgents } from '#shared/protocol/ludicrous.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import {
  BOX_LABEL, BOX_UNDER, controlsOf, DETOURS, NOBODY_ELSE, numbersOf, OPENING, PATH_STEPS, pathOf, phaseLine, startingTier, TIER_LABEL, tierWords,
  type Detour, type Path, type PathStep,
} from './ludicrous-page.ts'
import { areaLine, mapOf, mapTotals } from './ludicrous-map.ts'
import { SAMPLE_LUDICROUS } from './ludicrous-sample.ts'
import { NewProjectSheet } from './NewProjectSheet.tsx'
import { Segmented } from './parts.tsx'
import { useWorkView } from './store.ts'
import { IslandLand, nameStyle, plotStyle, SEA, WEATHER } from './WorldMap.tsx'
import './ludicrous.css'

/**
 * Ludicrous mode's page in Work (_specs/076-ludicrous-mode), beside YOLO: before a run, what it does, the project, how hard to push the
 * computer and the box; then the run's path, its numbers, the map of its areas and their history. Two controls only, the main button and
 * Stop, always under the box or the phase line. With no host it shows a sample run, and nothing reaches Hobkin.
 */
export function LudicrousScreen() {
  const { work, live } = useWorkView()
  const hosted = useLudicrous()
  const projects = (work?.projects ?? []).filter((project) => project.state === 'chosen' && project.kind !== 'goal')
  return <LudicrousPage state={live ? hosted : SAMPLE_LUDICROUS} projects={projects} live={live} />
}

export interface LudicrousPageProps {
  state: LudicrousState | null
  /** The code projects Work has, which a run can take. */
  projects: WorkProject[]
  live: boolean
  /** What the page starts with, and the folder as read, in place of the host's answer. */
  start?: { slug?: string; idea?: string; tier?: LudicrousTierAgents; folder?: LudicrousFolder }
}

export function LudicrousPage(props: LudicrousPageProps) {
  // A host from before Ludicrous sends no state, so there is nothing to plan with yet.
  if (!props.state) return <NoLudicrousYet />
  return <LudicrousRunPage {...props} />
}

function NoLudicrousYet() {
  return (
    <div className={SCREEN_SCROLLER}>
      <div className={`${SCREEN_COLUMN} flex flex-col gap-6 pb-20`}>
        <h1 className="eyebrow">Ludicrous mode</h1>
        <Opening />
        <p className="text-[13.5px] text-muted-foreground">This Hobkin's host does not run Ludicrous mode yet. It does once the host starts again.</p>
      </div>
    </div>
  )
}

function LudicrousRunPage({ state, projects, live, start = {} }: LudicrousPageProps) {
  const root = useRef<HTMLDivElement | null>(null)
  useStops(root)
  const run = state?.run ?? null
  const [slug, setSlug] = useState<string | null>(start.slug ?? run?.slug ?? null)
  const [idea, setIdea] = useState(start.idea ?? '')
  const [tier, setTier] = useState<LudicrousTierAgents>(() => start.tier ?? startingTier(state))
  const [answers, setAnswers] = useState<Record<string, string>>({})
  const [sending, setSending] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const [adding, setAdding] = useState(false)
  const newProject = useRef<HTMLButtonElement | null>(null)
  const read = useFolder(live, slug)
  const folder = start.folder ?? read
  const controls = controlsOf({ state, slug, idea, folder })
  const approving = controls.main.action === 'go' && !controls.main.disabled && !!run
  const projectSlug = controls.box ? slug : run?.slug
  const home = useHost(state => state.home)
  const epoch = useHost(state => state.epoch)
  const cwd = useHost(state => {
    const projects = (state.snapshot.work as { projects?: { slug?: string; path?: string }[] } | undefined)?.projects
    return projects?.find(project => project.slug === projectSlug)?.path
  })
  const scope = { home, project: cwd ?? null, form: 'ludicrous' as const }
  const [compute, setCompute] = useComputeChoices(scope)
  // A choice made while drafting the plan is a preference, not a grant. Only Go sends it.
  const boundWorker = !controls.box ? run?.workerMachine : null
  const choosing = live && !!cwd && (controls.box || approving) && !boundWorker
  const reading = usePoolVisibility(cwd, live && !!cwd && (choosing || approving))
  const worker = boundWorker ?? (choosing ? compute.machine : null)
  const computeArgs = packetComputeArgs(reading, worker, run?.id ?? '', !!cwd)
  const destination = destinationName(worker)

  // A run on the page names its project, and the box opens again on it after a stop in planning.
  useEffect(() => {
    if (run?.slug) setSlug((was) => was ?? run.slug)
  }, [run?.slug])

  const send = async (asked: () => Promise<unknown>) => {
    if (!live) return
    setSending(true)
    setProblem(null)
    try {
      await asked()
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error))
    } finally {
      setSending(false)
    }
  }
  const press = () => send(async () => {
    if (controls.main.action === 'plan' && slug) return runCommand('work.ludicrous.plan', { slug, idea: idea.trim(), tier })
    if (!approving || !computeArgs) return
    const result = await runCommand('work.ludicrous.go', { answers, ...computeArgs })
    rememberCompute(scope, { machine: worker, subagents: null })
    return result
  })
  const stop = () => send(() => runCommand('work.ludicrous.stop', {}))
  const picked = projects.find((project) => project.slug === slug) ?? null
  const finalResult = run && (run.phase === 'done' || run.phase === 'stopped') ? run.pr : null

  const launchHint: MountedLaunchHint = {
    form: 'ludicrous', engine: 'ludicrous', tier,
    folder: cwd ? 'project' : 'unknown', machine: worker ? 'named' : 'local', subagents: 'unknown',
    workspace: 'unknown', source: worker ? 'project' : 'none', admission: 'not observed',
  }
  return (
    <div ref={root} className={SCREEN_SCROLLER} data-launch-hints={choosing && home ? JSON.stringify(launchHint) : undefined}
      data-launch-hints-epoch={choosing && home ? epoch : undefined} data-ludicrous-drive-root="" data-ludicrous-run={run?.id ?? ''} data-ludicrous-phase={run?.phase ?? ''} data-ludicrous-run-project={run?.slug ?? ''} data-ludicrous-draft-project={slug ?? ''}>
      <div className={`${SCREEN_COLUMN} flex flex-col gap-6 pb-20`}>
        <header className="flex items-center justify-between gap-4">
          <h1 className="eyebrow">Ludicrous mode</h1>
          {run ? <span data-ludicrous-run-summary="" className="rounded-full bg-background px-3 py-1 font-mono text-[11px] text-muted-foreground">{run.name} · {run.slug} · {run.phase}</span> : null}
        </header>
        {finalResult ? (
          <p className="text-[12.5px]">
            Pull request: <a data-ludicrous-result={String(finalResult.draft)} href={finalResult.url} className="underline underline-offset-2">{finalResult.url}</a>
            {finalResult.draft ? ' (draft)' : ''}
          </p>
        ) : null}
        <RunPath path={pathOf(run)} />
        {controls.box ? (
          <>
            <Opening />
            <section aria-label="The run" className="grid gap-5 rounded-3xl bg-background px-5 py-4 sm:grid-cols-2">
              <ProjectField projects={projects} slug={slug} onPick={setSlug} onNew={() => setAdding(true)} newRef={newProject} live={live} />
              <TierField state={state} tier={tier} onPick={setTier} />
              {picked ? (
                <div className="sm:col-span-2">
                  <span className="eyebrow">Who else works here</span>
                  <p className="mt-1.5 text-[13px] leading-relaxed">{NOBODY_ELSE}</p>
                </div>
              ) : null}
            </section>
          </>
        ) : null}
        <section aria-label="Ludicrous controls" className="flex flex-col gap-3 rounded-3xl bg-background px-5 py-4">
          {controls.box ? (
            <label className="flex flex-col gap-2">
              <span className="font-heading text-[14px] font-medium">{BOX_LABEL}</span>
              <textarea
                value={idea}
                onChange={(event) => setIdea(event.target.value)}
                rows={5}
                className="w-full resize-y rounded-2xl border border-border bg-transparent px-3.5 py-2.5 text-[13.5px] leading-relaxed outline-none focus-visible:border-ring"
              />
              <span className="text-[12px] text-muted-foreground">{BOX_UNDER}</span>
            </label>
          ) : run ? (
            <div>
              <h2 className="font-heading text-[18px] font-semibold">
                {run.name}
                <span className="ml-2 font-mono text-[11px] font-normal text-muted-foreground">{run.tier} at once</span>
              </h2>
              <p aria-live="polite" className="mt-1 text-[13.5px] text-muted-foreground">
                {phaseLine(run)}
              </p>
              {run.pr && !finalResult ? (
                <p className="mt-1 text-[12.5px]">
                  Pull request: <a href={run.pr.url} className="underline underline-offset-2">{run.pr.url}</a>
                  {run.pr.draft ? ' (draft)' : ''}
                </p>
              ) : null}
              {run.lines.map((line) => (
                <p key={line} className="mt-1 text-[12.5px] text-muted-foreground">
                  {line}
                </p>
              ))}
            </div>
          ) : null}
          {choosing ? <ComputePicker label="Packet workers run on" reading={reading} target={worker} capability="ludicrous-packet-v1" allowed={!!cwd} onChoose={machine => setCompute({ machine, subagents: null })} /> : null}
          {controls.box && choosing ? <p className="text-[12px] text-muted-foreground">Planning stays on This Mac. Go Ludicrous authorizes the packet workers after you review the plan.</p> : null}
          {boundWorker ? (
            <p className="text-[13px]">
              Packet workers: {destinationName(boundWorker)}
              {run?.packetWorkers && ` · ${run.packetWorkers.queued} queued · ${run.packetWorkers.running} running · ${run.packetWorkers.unknown} unconfirmed`}
            </p>
          ) : null}
          <div className="flex flex-wrap items-center gap-3">
            <Button type="button" data-stop="" disabled={controls.main.disabled || sending || (approving && computeArgs === null)} onClick={() => void press()}>
              {controls.main.action === 'go' ? `${controls.main.label} · packet workers on ${destination}` : `${controls.main.label} on This Mac`}
            </Button>
            <Button type="button" variant="outline" data-stop="" disabled={controls.stop.disabled || sending} onClick={() => void stop()}>
              Stop
            </Button>
            {controls.main.reason ? <span className="text-[12.5px] text-muted-foreground">{controls.main.reason}</span> : null}
            {approving && computeArgs === null ? <span className="text-[12.5px] text-muted-foreground">The selected packet worker is unavailable or not allowed for this project.</span> : null}
            {problem ? <span className="text-[12.5px] text-destructive">{problem}</span> : null}
          </div>
        </section>
        {run && !controls.box ? <Numbers run={run} /> : null}
        {run?.phase === 'planning' ? <Planning run={run} /> : null}
        {run?.plan && (run.phase === 'plan-ready' || run.phase === 'stopped') ? <Plan plan={run.plan} answers={answers} onAnswer={setAnswers} /> : null}
        {run && run.areas.length && !controls.box ? <LudicrousMap areas={run.areas} name={run.name} /> : null}
        {run && run.history.length > 1 && !controls.box ? <History history={run.history} tier={run.tier} /> : null}
        {live ? null : <p className="text-[12px] text-muted-foreground">Sample run. No host is running, so nothing here reaches Hobkin.</p>}
      </div>
      <NewProjectSheet open={adding} from="work" live={live} onClose={() => setAdding(false)} returnTo={newProject} />
    </div>
  )
}

const FOLDER_READ_MS = 4000

/** The picked project's folder as the host reads it, again every few seconds while the box shows, so a commit enables the button. */
function useFolder(live: boolean, slug: string | null): LudicrousFolder | null {
  const connected = useHost((state) => state.link === 'open')
  const [folder, setFolder] = useState<LudicrousFolder | null>(null)
  useEffect(() => {
    setFolder(null)
    if (!slug) return
    if (!live) {
      setFolder({ clean: true, reason: null })
      return
    }
    if (!connected) return
    let gone = false
    let pending = false
    const show = (read: LudicrousFolder) => {
      if (!gone) setFolder(read)
    }
    const failed = (error: unknown) => show({ clean: false, reason: error instanceof Error ? error.message : String(error) })
    const read = () => {
      if (gone || pending || hostStore.getState().link !== 'open') return
      pending = true
      void runCommand('work.ludicrous.folder', { slug })
        .then(show, failed)
        .finally(() => { pending = false })
    }
    read()
    const stop = subscribeClock(FOLDER_READ_MS, read)
    return () => {
      gone = true
      stop()
    }
  }, [live, slug, connected])
  return folder
}

function Opening() {
  return (
    <section aria-label="What Ludicrous does" className="flex max-w-[72ch] flex-col gap-3 text-[14px] leading-relaxed">
      <p className="font-heading text-[22px] font-semibold leading-snug">{OPENING.lead}</p>
      {OPENING.paragraphs.map((paragraph, index) => (
        <p key={index}>{paragraph.map((part, at) => (part.bold ? <strong key={at}>{part.text}</strong> : <span key={at}>{part.text}</span>))}</p>
      ))}
    </section>
  )
}

function ProjectField({ projects, slug, onPick, onNew, newRef, live }: {
  projects: WorkProject[]
  slug: string | null
  onPick: (slug: string | null) => void
  onNew: () => void
  newRef: RefObject<HTMLButtonElement | null>
  live: boolean
}) {
  return (
    <div className="flex flex-col gap-2">
      <span className="eyebrow">Project</span>
      <div className="flex flex-wrap items-center gap-2">
        <select
          data-ludicrous-project=""
          aria-label="A project Work has"
          value={slug ?? ''}
          onChange={(event) => onPick(event.target.value || null)}
          className="h-8 min-w-[12rem] rounded-full border border-border bg-transparent px-3 text-[13px]"
        >
          <option value="">Pick a project Work has</option>
          {projects.map((project) => (
            <option key={project.slug} value={project.slug}>
              {project.name}
            </option>
          ))}
        </select>
        <Button ref={newRef} type="button" size="sm" variant="outline" data-stop="" data-ludicrous-new-project="" disabled={!live} onClick={onNew}>
          New project
        </Button>
      </div>
    </div>
  )
}

function TierField({ state, tier, onPick }: { state: LudicrousState | null; tier: LudicrousTierAgents; onPick: (tier: LudicrousTierAgents) => void }) {
  const machine = state?.machine
  const chosen = machine?.tiers.find((each) => each.agents === tier)
  const words = chosen && machine ? tierWords(chosen, machine.picked) : null
  return (
    <div className="flex flex-col gap-2">
      <span className="eyebrow">{TIER_LABEL}</span>
      <Segmented
        label={TIER_LABEL}
        name="ludicrous-tier"
        value={String(tier)}
        options={(machine?.tiers ?? []).map((each) => ({ value: String(each.agents), label: each.agents === machine?.picked ? `${each.agents} · Hobkin's pick` : String(each.agents) }))}
        onChoose={(value) => onPick(Number(value) as LudicrousTierAgents)}
      />
      {words ? <p className="text-[12.5px] text-muted-foreground">{words.line}</p> : null}
      {words?.risk ? <p className="text-[12.5px] text-destructive">{words.risk}</p> : null}
    </div>
  )
}

// The path's geometry, in a box 1000 wide: the steps along one line, Building a stretch of it, and the detours above and below it.
const LINE_Y = 76
const X: Record<PathStep, number> = { idea: 60, planning: 250, plan: 440, building: 610, done: 940 }
const BUILD_END = 800
const DETOUR_PATH: Record<Detour, string> = {
  waiting: `M ${X.building + 20} ${LINE_Y} C ${X.building + 50} 18, ${BUILD_END - 50} 18, ${BUILD_END - 20} ${LINE_Y}`,
  stopped: `M ${X.building + 20} ${LINE_Y} C ${X.building + 50} 134, ${BUILD_END - 50} 134, ${BUILD_END - 20} ${LINE_Y}`,
}
const DETOUR_LABEL_Y: Record<Detour, number> = { waiting: 24, stopped: 146 }
// A line stops this short of a step's node, and the flow after a step other than Building runs this far.
const NODE_GAP = 14
const FLOW_LENGTH = 106

const isStep = (id: PathStep | Detour): id is PathStep => PATH_STEPS.some((step) => step.id === id)

/** The line from each step to the next, solid once the run has gone along it. Building's runs on to Done, since Building is a stretch. */
function pathSegments(path: Path) {
  return PATH_STEPS.slice(0, -1).map((step, index) => {
    const next = PATH_STEPS[index + 1]!
    const end = step.id === 'building' ? X.done : X[next.id]
    const gone = path.passed.includes(next.id) || (path.passed.includes(step.id) && path.at === next.id)
    return { id: step.id, from: X[step.id] + NODE_GAP, to: end - NODE_GAP, passed: gone }
  })
}

/** Where the live flow runs while agents work on a step of the line: Building's whole stretch, or a way along the line after any other. */
function flowOf(path: Path): { from: number; to: number } | null {
  if (!path.working || !isStep(path.at)) return null
  const from = X[path.at] + NODE_GAP
  return { from, to: path.at === 'building' ? BUILD_END : from + FLOW_LENGTH }
}

function stateOf(path: Path, id: PathStep | Detour): 'now' | 'passed' | 'ahead' {
  if (path.at === id) return 'now'
  return isStep(id) && path.passed.includes(id) ? 'passed' : 'ahead'
}

const whereLabel = (path: Path) => [...PATH_STEPS, ...DETOURS].find(({ id }) => id === path.at)?.label ?? 'its idea'

/** The run's path: passed steps solid, steps ahead dotted, the detours fainter, and the step at work glowing with a flow along its line. */
function RunPath({ path }: { path: Path }) {
  const still = useStill()
  const flow = flowOf(path)
  return (
    <nav aria-label="Where the run is" className="ludicrous-path rounded-3xl bg-background px-3 py-2" data-still={still || undefined}>
      <svg viewBox="0 0 1000 156" role="img" aria-label={`The run is at ${whereLabel(path)}.`} className="w-full">
        {pathSegments(path).map((segment) => (
          <line key={segment.id} x1={segment.from} y1={LINE_Y} x2={segment.to} y2={LINE_Y} className="line" data-passed={segment.passed || undefined} />
        ))}
        {flow ? <line x1={flow.from} y1={LINE_Y} x2={flow.to} y2={LINE_Y} className="flow" /> : null}
        {DETOURS.map(({ id, label }) => (
          <g key={id} className="detour" data-now={path.at === id || undefined}>
            <path d={DETOUR_PATH[id]} className="line" />
            {path.at === id && path.working ? <path d={DETOUR_PATH[id]} className="flow" /> : null}
            <text x={(X.building + BUILD_END) / 2} y={DETOUR_LABEL_Y[id]} textAnchor="middle" className="label" data-state={stateOf(path, id)}>
              {label}
            </text>
          </g>
        ))}
        {PATH_STEPS.map(({ id, label }) => (
          <g key={id}>
            <circle cx={X[id]} cy={LINE_Y} r={id === path.at ? 11 : 8} className="node" data-state={stateOf(path, id)} />
            <text x={X[id]} y={id === 'building' ? LINE_Y - 20 : LINE_Y + 34} textAnchor="middle" className="label" data-state={stateOf(path, id)}>
              {label}
            </text>
          </g>
        ))}
      </svg>
    </nav>
  )
}

function Numbers({ run }: { run: LudicrousRun }) {
  return (
    <section aria-label="The run in numbers" className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {numbersOf(run).map(({ label, figure, after }) => (
        <div key={label} className="rounded-2xl bg-background px-4 py-3">
          <span className="eyebrow">{label}</span>
          <p className="mt-1 font-heading text-[26px] font-semibold tabular-nums leading-none">
            {figure}
            {after ? <small className="ml-1 text-[13px] font-normal text-muted-foreground">{after}</small> : null}
          </p>
        </div>
      ))}
    </section>
  )
}

const ROUNDS = ['Each planner drafts alone', 'Each reads the other four and answers them', 'One plan, then a spec for every area', 'Each checks the whole set against its lens']

function Planning({ run }: { run: LudicrousRun }) {
  const round = typeof run.round === 'number' ? run.round : 4
  return (
    <section aria-label="Planning" className="flex flex-col gap-3 rounded-3xl bg-background px-5 py-4">
      <span className="eyebrow">Five planners, four rounds</span>
      <ol className="flex flex-col gap-1.5 text-[13.5px]">
        {ROUNDS.map((words, index) => (
          <li key={words} className={cn('flex items-center gap-2', index + 1 < round ? 'text-muted-foreground line-through' : index + 1 === round ? 'font-medium' : 'text-muted-foreground')}>
            <span className="inline-grid size-5 place-items-center rounded-full border border-border font-mono text-[10px]">{index + 1}</span>
            {words}
          </li>
        ))}
      </ol>
      <blockquote className="border-l-2 border-border pl-3 text-[13px] text-muted-foreground">{run.idea}</blockquote>
    </section>
  )
}

function Plan({ plan, answers, onAnswer }: { plan: LudicrousPlan; answers: Record<string, string>; onAnswer: (next: Record<string, string>) => void }) {
  return (
    <section aria-label="The plan" className="flex flex-col gap-4 rounded-3xl bg-background px-5 py-4">
      <div>
        <span className="eyebrow">The areas</span>
        <ul className="mt-2 grid gap-2 sm:grid-cols-2">
          {plan.areas.map((area) => (
            <li key={area.id} className="text-[13px]">
              <b className="font-medium">{area.name}</b>
              {area.depends.length ? <span className="text-muted-foreground"> · builds on {area.depends.join(', ')}</span> : null}
              {area.summary ? <p className="text-[12.5px] text-muted-foreground">{area.summary}</p> : null}
            </li>
          ))}
        </ul>
      </div>
      {plan.questions.length ? (
        <div className="flex flex-col gap-3">
          <span className="eyebrow">Questions that change the plan</span>
          {plan.questions.map((question) => (
            <fieldset key={question.id} className="flex flex-col gap-1.5">
              <legend className="text-[13.5px] font-medium">{question.question}</legend>
              {question.options.map((option) => (
                <label key={option.id} className="flex items-center gap-2 text-[13px]">
                  <input
                    type="radio"
                    name={`ludicrous-${question.id}`}
                    checked={(answers[question.id] ?? question.pick) === option.id}
                    onChange={() => onAnswer({ ...answers, [question.id]: option.id })}
                  />
                  {option.label}
                  {option.id === question.pick ? <span className="text-[11px] text-muted-foreground">the planners' pick</span> : null}
                </label>
              ))}
              {question.why ? <p className="text-[12px] text-muted-foreground">{question.why}</p> : null}
            </fieldset>
          ))}
          <p className="text-[12px] text-muted-foreground">Go Ludicrous takes the planners' pick for any question you leave as it is.</p>
        </div>
      ) : null}
    </section>
  )
}

/** The plan's areas as islands on Hobkin's globe, each with its agents now, its leader and its steps. */
export function LudicrousMap({ areas, name }: { areas: readonly LudicrousArea[]; name: string }) {
  const still = useStill()
  const charted = mapOf(areas)
  return (
    <section aria-label="The map" className="relative">
      <header className="mb-4">
        <h2 className="eyebrow">{name} · {charted.length} areas</h2>
        <p className="mt-1 text-[12px] text-muted-foreground">{mapTotals(areas)}</p>
      </header>
      <div
        role="img"
        aria-label={`The plan's ${charted.length} areas as islands: ${charted.map(({ area }) => `${area.name}, ${areaLine(area)}`).join('; ')}.`}
        className="world @container relative mx-auto aspect-square w-full max-w-[clamp(420px,calc(100vh_-_300px),780px)]"
        data-still={still || undefined}
      >
        {SEA}
        {charted.map(({ island, area }, order) => (
          <IslandLand key={island.slug} island={island} order={order} live={area.agents > 0} paused={!area.open && !area.done} active={false} focused={false} still={still} landing={undefined} />
        ))}
        {WEATHER}
        {charted.map(({ island, area }) => (
          <div key={island.slug} aria-hidden="true" className="absolute left-0 top-0" style={plotStyle(island)}>
            <span className="world-name" style={nameStyle(island)}>
              <span className="block truncate font-heading text-[13px] font-semibold leading-[1.25]">{area.name}</span>
              {areaLine(area)
                .split(/ · (?=\d+\/\d+ steps$)/)
                .map((part) => (
                  <span key={part} className="block truncate font-mono text-[10px] leading-[1.35] text-muted-foreground">
                    {part}
                  </span>
                ))}
            </span>
          </div>
        ))}
      </div>
    </section>
  )
}

/** A line of the minutes in a small chart, from zero at the bottom to `most` at the top. */
function Chart({ label, now, points, most }: { label: string; now: string; points: number[]; most: number }) {
  const width = 440
  const height = 120
  const step = points.length > 1 ? width / (points.length - 1) : width
  const line = points.map((value, index) => `${(index * step).toFixed(1)},${(height - (value / Math.max(1, most)) * height).toFixed(1)}`).join(' ')
  return (
    <figure className="rounded-2xl bg-background px-4 py-3">
      <figcaption className="flex items-baseline justify-between text-[12.5px]">
        <b className="font-medium">{label}</b>
        <span className="font-mono text-muted-foreground">{now}</span>
      </figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${label}: ${now}`} className="ludicrous-chart mt-2 w-full">
        <polyline points={line} />
      </svg>
    </figure>
  )
}

function History({ history, tier }: { history: LudicrousMinute[]; tier: number }): ReactNode {
  const last = history.at(-1)!
  return (
    <section aria-label="History" className="grid gap-3 sm:grid-cols-2">
      <Chart label="Agents running" now={`${last.running} of ${tier}`} points={history.map((minute) => minute.running)} most={tier} />
      <Chart label="Agents spawned" now={String(last.spawned)} points={history.map((minute) => minute.spawned)} most={Math.max(...history.map((minute) => minute.spawned))} />
    </section>
  )
}
