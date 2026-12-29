import { BriefcaseBusiness, Building2, CalendarDays, CodeXml, FileWarning, House, MessageCircle, Plus } from 'lucide-react'
import { AnimatePresence, motion } from 'motion/react'
import { useMemo, type KeyboardEvent } from 'react'
import { Hob } from '@/avatar/Hob.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { spring, tween } from '@/lib/motion.ts'
import { askForFirstRoutine, askForTemplate, askToFix, templateSuggestion, repairSuggestion } from './ask.ts'
import { stopIf } from './look.ts'
import { Choice } from './parts.tsx'
import { byNextRun, type RoutineFacts } from './rules.ts'
import { Sky, type SkyProps } from './Sky.tsx'
import type { RoutinesView } from './store.ts'
import type { DefinitionError, RoutineTemplate } from './types.ts'
import { clockText, dateLabel, dayWord, errorFile, errorText, untilText, zoneText } from './words.ts'

/** The pieces of the Routines screen around its lists: the sky and its headline, broken files, templates, the empty home. */

const VIEWS: readonly { value: RoutinesView; label: string }[] = [
  { value: 'all', label: 'All routines' },
  { value: 'week', label: 'Next 7 days' },
]

const capitalised = (text: string) => text.charAt(0).toUpperCase() + text.slice(1)

/** "Inbox watch is running.", or "2 routines are held." Nothing when no routine is in that state. */
function stateNote(facts: RoutineFacts[], state: 'running' | 'held'): string | null {
  const inState = facts.filter((item) => item.state === state)
  if (inState.length === 0) return null
  if (inState.length === 1) return `${inState[0]!.routine.title} is ${state}.`
  return `${inState.length} routines are ${state}.`
}

/** What the headline says: what runs next, and what is running now. */
function headlineOf(facts: RoutineFacts[], now: number, zone: string): { title: string; sub: string } {
  if (facts.length === 0) return { title: 'No routines yet', sub: 'Ask Hobkin for a first one below.' }

  const notes = [stateNote(facts, 'running'), stateNote(facts, 'held')].filter((note) => note !== null)
  // byNextRun puts a routine with no next run last, so the first one runs soonest, if any does.
  const soonest = facts.toSorted(byNextRun)[0]!
  const next = soonest.next
  if (!next) return { title: 'Nothing is due to run', sub: ['Every routine is off or done.', ...notes].join(' ') }

  const own = soonest.routine.timezone
  const at = own === zone ? clockText(next.at, own) : `${clockText(next.at, own)} ${zoneText(own, next.at)}`
  const when = `${capitalised(dayWord(next.at, own, now))}, ${untilText(next.at, now)}.`
  return {
    title: `${soonest.routine.title} runs next, at ${at}`,
    sub: [when, ...notes].join(' '),
  }
}

interface SkyTileProps extends SkyProps {
  facts: RoutineFacts[]
  view: RoutinesView
  onView: (view: RoutinesView) => void
  walkable: boolean
  /** Without it, the screen offers no new routine. */
  onNewRoutine?: () => void
  empty: boolean
}

/** The sky with its headline over it, the choice of view and the way to a new routine. */
export function SkyTile({ facts, view, onView, walkable, onNewRoutine, empty, ...sky }: SkyTileProps) {
  const { title, sub } = headlineOf(facts, sky.now, sky.zone)

  return (
    <section aria-label="Today" className="overflow-hidden rounded-3xl bg-tone-2">
      <header className="flex flex-wrap items-start justify-between gap-x-4 gap-y-3 px-5 pt-4">
        <div className="min-w-0">
          <p className="eyebrow">
            {dateLabel(sky.now, sky.zone)}, {clockText(sky.now, sky.zone)} {zoneText(sky.zone, sky.now)}
          </p>
          <AnimatePresence mode="popLayout" initial={false}>
            <motion.div key={title} initial={{ opacity: 0, transform: 'translateY(10px)' }} animate={{ opacity: 1, transform: 'translateY(0px)', transition: { transform: spring.rise, opacity: tween.enter } }} exit={{ opacity: 0, transform: 'translateY(-8px)', transition: tween.exit }}>
              <p className="mt-1 font-heading text-[20px] leading-tight font-semibold tracking-[-0.022em]">{title}</p>
              <p className="mt-0.5 text-[13px] text-muted-foreground">{sub}</p>
            </motion.div>
          </AnimatePresence>
        </div>
        {empty ? null : (
          <div className="flex flex-wrap items-center gap-2">
            <Choice label="Show" value={view} options={VIEWS} onChoose={onView} stop={walkable} />
            {onNewRoutine ? (
              <Button variant="outline" {...stopIf(walkable)} data-routine-definition="draft" onClick={onNewRoutine}>
                <Plus aria-hidden="true" />
                New routine
              </Button>
            ) : null}
          </div>
        )}
      </header>
      <Sky {...sky} />
    </section>
  )
}

/** A few words that confirm a message went to Hobkin, gone again after a moment. */
export function Suggested({ shown }: { shown: boolean }) {
  return (
    <AnimatePresence>
      {shown ? (
        <motion.p
          role="status"
          className="flex items-center justify-center gap-1.5 text-[12.5px] text-muted-foreground"
          initial={{ opacity: 0, transform: 'translateY(6px)' }}
          animate={{ opacity: 1, transform: 'translateY(0px)', transition: { transform: spring.alive, opacity: tween.enter } }}
          exit={{ opacity: 0, transition: tween.exit }}
        >
          <MessageCircle className="size-3.5" aria-hidden="true" />A message for Hobkin is ready to send.
        </motion.p>
      ) : null}
    </AnimatePresence>
  )
}

/** Files Hobkin's loader could not read, each with its path. The other routines load as usual. */
export function BrokenFiles({ errors, walkable, onAsked }: { errors: DefinitionError[]; walkable: boolean; onAsked: () => void }) {
  return (
    <section aria-label="Routine files that did not load" className="flex flex-col gap-2 rounded-2xl bg-bad/10 p-4">
      <h3 className="eyebrow flex items-center gap-1.5 !text-bad-fg">
        <FileWarning className="size-3.5" aria-hidden="true" />
        {errors.length === 1 ? 'One routine file did not load' : `${errors.length} routine files did not load`}
      </h3>
      <ul className="flex flex-col gap-2">
        {errors.map((error) => (
          <li key={error.path} className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div className="min-w-0 flex-1">
              <p className="font-mono text-[12.5px] break-all" title={error.path}>
                {errorFile(error)}
              </p>
              <p className="text-[13.5px]">{capitalised(errorText(error))}.</p>
            </div>
            <Button
              variant="outline"
              size="sm"
              {...stopIf(walkable)}
              data-routine-definition="repair" data-routine-definition-id={error.path} data-routine-definition-words={repairSuggestion(errorFile(error), errorText(error))}
              onClick={() => {
                askToFix(errorFile(error), errorText(error))
                onAsked()
              }}
            >
              Ask Hobkin to fix it
            </Button>
          </li>
        ))}
      </ul>
      <p className="text-[12.5px] text-muted-foreground">The other routines load as usual. This one runs again once its file reads.</p>
    </section>
  )
}

const SECTIONS = [
  { goal: 'project', label: 'Workday', icon: CalendarDays },
  { goal: 'code', label: 'Engineering', icon: CodeXml },
  { goal: 'business', label: 'Business', icon: Building2 },
  { goal: 'life', label: 'Personal', icon: House },
  { goal: 'job', label: 'Career', icon: BriefcaseBusiness },
] as const

// The first goal is who setup recommends a template to, not always what it does.
const WORKDAY = new Set(['morning-brief', 'meeting-prep', 'end-of-day', 'slack', 'weekly-review'])

function templateGroups(templates: RoutineTemplate[]) {
  const columns = SECTIONS.map(section => ({ ...section, rows: [] as RoutineTemplate[] }))
  const byGoal = new Map<string, RoutineTemplate[]>(columns.map(({ goal, rows }) => [goal, rows]))
  for (const template of templates) {
    const goal = template.source === 'hobkin' && WORKDAY.has(template.id) ? 'project' : template.goals[0]
    const rows = byGoal.get(goal ?? 'life') ?? byGoal.get('life')!
    rows.push(template)
  }
  for (const { rows } of columns) rows.sort((a, b) => a.title.localeCompare(b.title))
  return columns.filter(({ rows }) => rows.length)
}

/** Up and Down use the screen's normal stops. Left and Right keep the row where the next group has one. */
function acrossGroups(event: KeyboardEvent<HTMLDivElement>, column: number) {
  const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
  if (!delta) return
  event.preventDefault()
  const group = event.currentTarget
  const next = group.parentElement?.querySelectorAll('[role="group"]')[column + delta]
  if (!next) return
  const row = [...group.querySelectorAll('button')].findIndex(button => button === event.target)
  const buttons = next.querySelectorAll('button')
  buttons[Math.min(row, buttons.length - 1)]?.focus()
}

export function Templates({ templates, walkable, onAsked }: { templates: RoutineTemplate[]; walkable: boolean; onAsked: () => void }) {
  const groups = useMemo(() => templateGroups(templates), [templates])
  if (!groups.length) return null

  return (
    <section aria-label="Templates" className="@container rounded-2xl bg-background p-5">
      <h3 className="font-heading text-[17px] font-semibold tracking-tight">Start from a template</h3>
      <p className="mt-1 text-[13px] text-muted-foreground">Choose a template to set it up in chat.</p>
      <div className="mt-5 grid grid-cols-2 items-start gap-x-4 gap-y-6 @min-[580px]:grid-cols-3 @min-[960px]:grid-cols-5">
        {groups.map(({ goal, label, icon: Icon, rows }, column) => (
          <div key={goal} role="group" aria-label={label} onKeyDown={event => acrossGroups(event, column)} className="min-w-0">
            <h4 className="eyebrow mb-2 flex items-center gap-2 border-b border-border px-2 pb-2">
              <Icon aria-hidden="true" className="size-4 shrink-0" />
              {label}
            </h4>
            {rows.map(template => (
              <Tooltip key={template.id}>
                <TooltipTrigger
                  type="button"
                  aria-label={`${template.title}, ${template.recurrence}. ${template.summary}`}
                  data-routine-definition="template"
                  data-routine-definition-id={template.id}
                  data-routine-definition-words={templateSuggestion(template)}
                  {...stopIf(walkable)}
                  onClick={() => {
                    askForTemplate(template)
                    onAsked()
                  }}
                  className="flex h-9 w-full items-center rounded-lg px-2 text-left text-[13.5px] outline-offset-[-2px] transition-colors hover:bg-tone-1 focus-visible:bg-tone-1"
                >
                  <span className="truncate">{template.title}</span>
                </TooltipTrigger>
                <TooltipContent sideOffset={6} className="flex-col items-start gap-1 text-left leading-snug whitespace-normal [overflow-wrap:anywhere]">
                  <span>{template.summary}</span>
                  <span className="text-muted-foreground">{template.recurrence}</span>
                </TooltipContent>
              </Tooltip>
            ))}
          </div>
        ))}
      </div>
    </section>
  )
}

/** No routines yet: what a routine is, and the one way to get the first one. */
export function EmptyHome({ walkable, onAsked, asked }: { walkable: boolean; onAsked: () => void; asked: boolean }) {
  return (
    <section aria-label="No routines yet" className="flex flex-col items-center gap-4 rounded-3xl bg-background px-6 py-10 text-center">
      <Hob mood="hello" size={92} stage="var(--background)" />
      <div className="flex max-w-[50ch] flex-col gap-2">
        <h3 className="font-heading text-[22px] leading-tight font-semibold tracking-[-0.022em]">A routine is a check Hobkin runs by itself</h3>
        <p className="text-[15px] leading-relaxed text-muted-foreground">
          You choose what it looks at and when: every day, every week, every month, or once. Each run reports what it found, and a run that finds nothing new stays quiet.
        </p>
      </div>
      <Button
        size="lg"
        data-routine-definition="first"
        {...stopIf(walkable)}
        onClick={() => {
          askForFirstRoutine()
          onAsked()
        }}
        className="px-4"
      >
        <MessageCircle aria-hidden="true" />
        Ask Hobkin for a first routine
      </Button>
      <Suggested shown={asked} />
    </section>
  )
}

/** One quiet line: this is sample data, and a way to see the screen with none. */
export function SampleLine({ sample, walkable, onToggle }: { sample: 'full' | 'empty'; walkable: boolean; onToggle: () => void }) {
  return (
    <p className="flex flex-wrap items-center justify-center gap-x-2 px-2 pt-1 text-[12px] text-muted-foreground">
      <span>Sample routines, not your own. Hobkin's real ones show here once the host is connected.</span>
      <button
        type="button"
        {...stopIf(walkable)}
        onClick={onToggle}
        className="rounded-full px-1.5 underline decoration-border-strong underline-offset-2 outline-none hover:text-foreground focus:text-foreground focus:[box-shadow:0_0_0_1.5px_var(--hb-focus)]"
      >
        {sample === 'full' ? 'See an empty home' : 'Bring the sample back'}
      </button>
    </p>
  )
}
