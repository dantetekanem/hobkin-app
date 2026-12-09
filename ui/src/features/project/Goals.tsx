import { MessageSquare, Pause, Play, Trash2 } from 'lucide-react'
import { memo, useMemo, useState, type FormEvent, type KeyboardEvent } from 'react'
import { requestCanvasFocus } from '@/app/focus.ts'
import { useView } from '@/app/view-store.ts'
import { Button } from '@/components/ui/button.tsx'
import { SaidLine } from '@/features/work/parts.tsx'
import { hobkinAgentId, type HobkinSummary } from '#shared/protocol/hobkins.ts'
import type { WorkGoal } from '#shared/protocol/work.ts'
import { runCommand, useListHostKept } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { goalRowsOf, type GoalRow } from './goals.ts'
import { SECTION_ID } from './model.ts'
import { Block, Chip, Empty, type ChipTone } from './parts.tsx'

/**
 * The goals the user wrote for this project (080-project-goals): a box to write a new one and Plan it, then each goal
 * with where it stands, its conversation, and Pause, Resume and Remove. Without a host there is nothing to plan.
 */

type Said = { tone: 'done' | 'refused'; text: string }
type Planner = Pick<HobkinSummary, 'id' | 'state' | 'waiting'>

const NO_PLANNERS: readonly Planner[] = []
const PHASE: Record<GoalRow['phase'], { label: string; tone: ChipTone }> = {
  planning: { label: 'Planning', tone: 'live' },
  building: { label: 'Building', tone: 'live' },
  done: { label: 'Done', tone: 'ok' },
  paused: { label: 'Paused', tone: 'warn' },
}
const PLANNING_STARTED = 'Planning started. Open its conversation from the goal to read the plan and answer it.'

const failureOf = (error: unknown): Said => ({ tone: 'refused', text: error instanceof Error ? error.message : String(error) })
const samePlanners = (held: readonly Planner[], next: readonly Planner[]) => (JSON.stringify(held) === JSON.stringify(next) ? held : next)

/** The hobkins that plan these goals, as the list has them now. The block draws again only when one of theirs changes. */
function usePlanners(goals: readonly WorkGoal[]): readonly Planner[] {
  const ids = goals.flatMap(({ hobkin }) => (hobkin ? [hobkin] : []))
  return useListHostKept((state) => {
    const listed = state.snapshot.hobkins ?? []
    const planners = listed.filter(({ id }) => ids.includes(id)).map(({ id, state: talk, waiting }) => ({ id, state: talk, waiting }))
    return planners.length ? planners : NO_PLANNERS
  }, samePlanners)
}

export const GoalsBlock = memo(function GoalsBlock({ slug, goals, live }: { slug: string; goals: readonly WorkGoal[]; live: boolean }) {
  const planners = usePlanners(goals)
  const rows = useMemo(() => goalRowsOf(goals, planners), [goals, planners])

  return (
    <Block id={SECTION_ID.goals} label="Goals" count={rows.length || undefined}>
      <NewGoal slug={slug} live={live} />
      {rows.length ? (
        <ul className="flex flex-col gap-1.5">
          {rows.map((row) => (
            <li key={row.id}>
              <GoalLine slug={slug} row={row} live={live} />
            </li>
          ))}
        </ul>
      ) : (
        <Empty>No goals yet. Write what this project should reach, and hobkin plans it with you before anything is built.</Empty>
      )}
    </Block>
  )
})

/** The box a goal is written in, and Plan it, which starts the hobkin that plans it with the user. ⌘Enter plans it too. */
function NewGoal({ slug, live }: { slug: string; live: boolean }) {
  const [words, setWords] = useState('')
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<Said | null>(null)
  const ready = live && !busy && words.trim().length > 0

  const plan = async () => {
    if (!ready) return
    setBusy(true)
    setSaid(null)
    try {
      await runCommand('work.goal.add', { slug, words: words.trim() })
      setWords('')
      setSaid({ tone: 'done', text: PLANNING_STARTED })
    } catch (error) {
      setSaid(failureOf(error))
    } finally {
      setBusy(false)
    }
  }
  const onSubmit = (event: FormEvent) => {
    event.preventDefault()
    void plan()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key !== 'Enter' || !(event.metaKey || event.ctrlKey)) return
    event.preventDefault()
    void plan()
  }

  return (
    <form data-ui-drive-hold={words.length || busy ? 'draft' : undefined} onSubmit={onSubmit} className="flex flex-col gap-2 rounded-2xl bg-background px-3.5 py-3">
      <textarea
        value={words}
        onChange={(event) => setWords(event.target.value)}
        onKeyDown={onKeyDown}
        rows={2}
        maxLength={4000}
        disabled={!live}
        aria-label={`A new goal for ${slug}`}
        placeholder="What should this project reach? Such as: plan a paid option to monetize it"
        className="min-h-12 w-full resize-y bg-transparent text-[13.5px] leading-relaxed outline-none placeholder:text-muted-foreground disabled:opacity-60"
      />
      <div className="flex items-center gap-3">
        <span className="min-w-0 flex-1 text-[12px] leading-snug text-muted-foreground">An agent plans it with you first. Nothing is built until you agree to the plan.</span>
        <Button type="submit" data-tip-use="plan" data-stop="" disabled={!ready} focusableWhenDisabled>
          {busy ? 'Starting…' : 'Plan it'}
        </Button>
      </div>
      {said ? <SaidLine tone={said.tone}>{said.text}</SaidLine> : null}
    </form>
  )
}

/** One goal: where it stands, how far its tasks are, and its buttons. Remove asks once more before it drops anything. */
function GoalLine({ slug, row, live }: { slug: string; row: GoalRow; live: boolean }) {
  const [busy, setBusy] = useState(false)
  const [said, setSaid] = useState<Said | null>(null)
  const [removing, setRemoving] = useState(false)
  const phase = PHASE[row.phase]
  const yourTurn = row.phase === 'planning' && row.talk === 'your-turn'
  const planner = row.hobkin && row.talk !== 'ended' ? row.hobkin : null

  const change = async (state: 'active' | 'paused' | 'removed') => {
    setBusy(true)
    setSaid(null)
    try {
      const { message } = await runCommand('work.goal.change', { slug, goal: row.id, state })
      setSaid({ tone: 'done', text: message })
    } catch (error) {
      setSaid(failureOf(error))
    } finally {
      setBusy(false)
    }
  }
  const openConversation = () => {
    if (!planner) return
    useView.getState().openAgentCanvas(hobkinAgentId(planner))
    // The keyboard goes along to the conversation.
    requestCanvasFocus()
  }

  return (
    <div role="group" aria-label={`Goal: ${row.title}. ${row.standing}.`} data-goal={row.id} data-goal-project={live ? slug : undefined} data-goal-planner={live ? planner ?? undefined : undefined} tabIndex={-1} className="flex flex-col gap-2 rounded-2xl bg-background px-3.5 py-2.5">
      <div className="flex items-start gap-3">
        <Chip tone={phase.tone} className="mt-0.5">
          {phase.label}
        </Chip>
        <span className="min-w-0 flex-1">
          <span title={row.rest ? `${row.title}\n${row.rest}` : row.title} className="block text-[13.5px] leading-snug font-medium">
            {row.title}
          </span>
          <span className={cn('mt-0.5 block text-[12px]', yourTurn ? 'text-sun-fg' : 'text-muted-foreground')}>{row.standing}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          {planner ? (
            <Button variant="outline" size="sm" data-stop="" data-goal-conversation={live ? planner : undefined} onClick={openConversation}>
              <MessageSquare aria-hidden="true" />
              Conversation
            </Button>
          ) : null}
          {row.pausable ? (
            <Button variant="ghost" size="sm" data-stop="" disabled={!live || busy} focusableWhenDisabled onClick={() => void change('paused')}>
              <Pause aria-hidden="true" />
              Pause
            </Button>
          ) : null}
          {row.resumable ? (
            <Button variant="ghost" size="sm" data-stop="" disabled={!live || busy} focusableWhenDisabled onClick={() => void change('active')}>
              <Play aria-hidden="true" />
              Resume
            </Button>
          ) : null}
          <Button variant="ghost" size="sm" data-stop="" disabled={!live || busy} focusableWhenDisabled aria-expanded={removing} onClick={() => setRemoving(true)}>
            <Trash2 aria-hidden="true" />
            Remove
          </Button>
        </div>
      </div>
      {row.progress === null ? null : <TasksBar progress={row.progress} />}
      {removing ? (
        <div data-ui-drive-hold="confirmation" className="flex flex-wrap items-center gap-2">
          <span className="min-w-0 flex-1 text-[12.5px] leading-snug">Remove this goal? Its tasks that wait are dropped, and finished work stays.</span>
          <Button
            variant="destructive"
            size="sm"
            data-stop=""
            onClick={() => {
              setRemoving(false)
              void change('removed')
            }}
          >
            Remove goal
          </Button>
          <Button variant="ghost" size="sm" data-stop="" onClick={() => setRemoving(false)}>
            Keep it
          </Button>
        </div>
      ) : null}
      {said ? <SaidLine tone={said.tone}>{said.text}</SaidLine> : null}
    </div>
  )
}

/** How far a goal's tasks are, as a thin bar. */
function TasksBar({ progress }: { progress: number }) {
  const percent = Math.round(progress * 100)
  return (
    <div role="progressbar" aria-label="Its tasks finished" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent} className="h-1.5 overflow-hidden rounded-full bg-surface-2">
      <div className="h-full rounded-full bg-ok transition-[width] duration-300 ease-[ease]" style={{ width: `${percent}%` }} />
    </div>
  )
}
