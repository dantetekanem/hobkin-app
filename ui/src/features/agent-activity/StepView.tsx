import { Braces, Check, ChevronRight, FilePenLine, FileText, FolderOpen, Globe, MessageSquareText, Search, SquareTerminal, TriangleAlert, Wrench, type LucideIcon } from 'lucide-react'
import { createContext, Fragment, memo, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { FilePath } from '@/components/FilePath.tsx'
import { BufferedMarkdown, GrowingMarkdown } from '@/features/chat/markdown.ts'
import { useGlosses } from '@/features/chat/dressing.ts'
import { GlossedText, useNearView } from '@/features/chat/ReplyText.ts'
import type { ReplySurface } from '#shared/protocol/replies.ts'
import { useSettings } from '@/features/settings/store.ts'
import { ToolName } from '@/features/settings/ToolName.tsx'
import { COUNT_COLOR, RANGE_COLOR } from '@/features/settings/tool-colors.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { nextReveal, revealedNow } from '@/features/chat/stream-buffer.ts'
import { usePaced } from '@/features/chat/use-paced.ts'
import { languageOf } from '@/features/review/code/languages.ts'
import { cn } from '@/lib/utils.ts'
import './agent-activity.css'
import { Arrivals, useArrival } from './arrive.ts'
import { useBlock, useBlocks } from './blocks.ts'
import { diffsOf, placesOf, type Part, type Place } from './change-parts.ts'
import { ChangeDiff } from './ChangeDiff.tsx'
import { CodeText, MoreButton } from './CodeText.tsx'
import { BOX } from './boxes.ts'
import { CacheMissRow } from './CacheMissRow.tsx'
import { CodemodeCall } from './CodemodeCall.tsx'
import { useKeptReport, type KeptReport } from './kept-report.ts'
import { codemodeOf, codemodeText, codemodeWarning, codemodeWords, fileLabels, fittingFileLabel, type CodemodeWords } from './codemode.ts'
import { nameCommand, shortCommand } from './command-label.ts'
import { cutOf, cutWords, type CutState } from './cut-output.ts'
import { liveIf } from './glow.ts'
import { earlierWords, type EarlierRow } from './newest.ts'
import { entryAuthority, savedEntries } from './saved-authority.ts'
import { wholeOutput } from './older-steps.ts'
import { previewOf } from './preview.ts'
import { RowStamp, Stamped } from './Stamp.tsx'
import { atOf, foldOf, isBrowserTool, looksParts, readNames, sameStep, tailOf, type CallState, type Change, type Command, type Look, type LookKind, type Step } from './steps.ts'
import { useUnfold, type Unfold } from './unfold.ts'
import { ExperimentStep } from '@/features/autoresearch/ExperimentStep.tsx'
import { proofCheckOf } from '@/features/proofs/proof-match.ts'
import { ProofCheckStep, useCheckRun } from '@/features/proofs/ProofCheckStep.tsx'
import { useNear } from './use-colors.ts'
import type { EntryTime } from './use-agent-activity.ts'
import { textHeight } from './windowed-place.ts'

/** A running command shows at most this many of its last lines (021 A5). One that failed shows as many. */
const TAIL_LINES = 12
/** A finished command that stays open shows fewer. */
const DONE_LINES = 6

type TimeOf = (id: string) => EntryTime | undefined

/** How wide a row's own words stand in a list `width` pixels wide: less the row's inset and the times' column beside it. */
export const rowTextWidth = (width: number) => Math.max(0, width - 92)

/**
 * How tall a step not drawn yet is guessed to be in a windowed list `width` pixels wide (windowed-list.tsx): what it
 * said by its words, at the width they wrap at, and any other folded to its one row.
 */
export function stepHeight(step: Step, width: number): number {
  return step.kind === 'says' ? textHeight(step.text, rowTextWidth(width) * 0.92) : 36
}

/** How tall a message's bubble is guessed to be in a windowed list `width` pixels wide: its words at the bubble's width, and its padding. */
export const bubbleHeight = (text: string, width: number, fullWidth = false) => 16 + textHeight(text, rowTextWidth(width) * (fullWidth ? 1 : 0.72) - 28)

/**
 * The run whose steps these are, so an output the feed cut to its ends can be read whole from the run's saved session.
 * None for the main chat and for teams agents, whose outputs then say only how long they are.
 */
export const StepJob = createContext<string | null>(null)

/** The entries the step drawn was made from, so a part of it finds its own. */
const StepEntries = createContext<readonly ActivityEntry[]>([])

/**
 * One step of an agent's work as its canvas draws it: what it said as Markdown, its commands folded into one group,
 * a file it changed as a diff, and what it read in one row. Each kind of tool block arrives open or closed to its
 * one-line header as Settings says, and opens or closes by that header, or with every other block by Control+O
 * (blocks.ts). A step that comes after the canvas was drawn fades in as it moves up from just below (arrive.ts), and
 * nothing of it changes size. A step that did not change is not drawn again. One out of view is still painted: WebKit
 * left a step that skipped its painting there (content-visibility) blank for a few frames as it scrolled into view,
 * and a new step blank at a guessed height, so the page flickered while steps came in.
 */
export const StepItem = memo(
  function StepItem({ step, timeOf, ended, renderSays, glossSurface, glossAsk = false, transcriptTarget }: { step: Step; timeOf: TimeOf; ended: boolean; renderSays?: (text: string) => ReactNode; glossSurface?: ReplySurface; glossAsk?: boolean; transcriptTarget?: string }) {
    const run = useContext(StepJob)
    const blockTurn = useBlocks(state => state.turn)
    const arrival = useArrival()
    const mode = useSettings(state => step.kind === 'says' ? state.messageReveal : 'natural')
    // A finished message where replies are glossed shows with an integration's glosses; only the newest asks
    // (093-reply-glosses).
    const words = useRef<HTMLLIElement | null>(null)
    const near = useNearView(words, glossAsk)
    const glosses = useGlosses(step.kind === 'says' && !step.writing && glossSurface ? step.text : null, glossSurface ?? 'durable', near && glossAsk, 'assistant')
    const reply = step.kind === 'says' && !step.writing ? (renderSays?.(step.text) ?? (glosses ? <div className={TRANSCRIPT_PROSE}><GlossedText text={step.text} glosses={glosses} /></div> : null)) : null
    const buffered = mode !== 'natural' && step.kind === 'says' && !reply
    const storedReply = Boolean(transcriptTarget && step.kind === 'says' && !step.writing && step.entries[0]?.state === 'completed')
    return (
      <li
        ref={words}
        data-step={step.kind}
        data-step-block-turn={blockTurn}
        data-step-key={step.key}
        data-chat-message-target={storedReply ? transcriptTarget : undefined}
        data-chat-message-id={storedReply ? step.key : undefined}
        data-step-run={run ?? '#main'}
        data-step-entries={step.entries.map(entry => entry.id).join('\n')}
        data-step-saved={run ? savedEntries(run, step.entries) : undefined}
        data-step-authority={entryAuthority(run ?? '#main', step.entries)}
        tabIndex={-1}
        className={cn(
          // No CSS containment on transcript rows: WebKit isolated layers inside a scrolling transcript can skip dirty-rect repaints on scroll.
          'w-full min-w-0 rounded-[18px] text-left outline-none focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]',
          !buffered && arrival,
        )}
      >
        {/* On a page that shows times, the step's first row has its time beside it. A group of commands times each of its rows. */}
        <Stamped at={step.kind === 'shell' ? undefined : atOf(step)} line={step.kind === 'says' ? 'text' : 'row'}>
          <StepEntries.Provider value={step.entries}>
            {buffered ? <div className={TRANSCRIPT_PROSE}>
              <BufferedMarkdown text={step.text} writing={!ended && Boolean(step.writing)} />
            </div> : reply ?? <StepBody step={step} timeOf={timeOf} ended={ended} />}
          </StepEntries.Provider>
        </Stamped>
      </li>
    )
  },
  (before, after) => before.timeOf === after.timeOf && before.ended === after.ended && before.renderSays === after.renderSays && before.glossSurface === after.glossSurface && before.glossAsk === after.glossAsk && before.transcriptTarget === after.transcriptTarget && sameStep(before.step, after.step),
)

/**
 * The row above a long conversation's newest steps (newest.ts): how many came before them, and a press that draws forty
 * more, or, with all the steps held drawn, a press that reads forty more from the run's saved session, saying so until
 * they come. It keeps its place and its one line while it reads. Up and Down walk onto it as onto a step, and Enter or
 * Right presses it.
 */
export function EarlierSteps({ row, onMore }: { row: EarlierRow; onMore: () => void }) {
  const reading = row.kind === 'saved' && row.loading
  return (
    <li data-agent-earlier={row.kind} data-step="earlier" tabIndex={-1} className="flex justify-center rounded-[18px] outline-none focus-visible:[box-shadow:0_0_0_2px_var(--hb-focus)]">
      <button
        type="button"
        data-step-toggle
        aria-expanded={false}
        aria-busy={reading || undefined}
        onClick={reading ? undefined : onMore}
        className="rounded-full px-3 py-1 text-[12px] text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-tone-1 hover:text-foreground"
      >
        {earlierWords(row)}
      </button>
    </li>
  )
}

function StepBody({ step, timeOf, ended }: { step: Step; timeOf: TimeOf; ended: boolean }) {
  switch (step.kind) {
    case 'codemode':
      return <CodemodeStep step={step} timeOf={timeOf} />
    case 'notice':
      if (step.key.startsWith('cache-miss:')) return <CacheMissRow>{step.text}</CacheMissRow>
      return <p className="text-[13px] text-muted-foreground">{step.text}</p>
    case 'says':
      return <Says text={step.text} writing={!ended && Boolean(step.writing)} />
    case 'shell':
      return <ShellGroup id={step.key} commands={step.commands} timeOf={timeOf} />
    case 'change':
      return <ChangeBlock id={step.key} entries={step.entries} change={step.change} />
    case 'looks':
      return <Looks id={step.key} looks={step.looks} />
    case 'tool':
      return <OtherTool id={step.key} name={step.name} summary={step.summary} state={step.state} output={step.output} failure={step.failure} time={timeOf(step.key)} />
    case 'report':
      return <AgentReport step={step} />
    case 'experiment':
      return <ExperimentStep step={step} />
  }
}

/** What an opened report says while its words are not there: being read, or its summary and why there is no more. */
function withoutReport(kept: KeptReport, summary: string): string {
  if (kept.state === 'reading') return 'Reading its report…'
  if (kept.state === 'missing') return summary ? `${summary} (teams no longer keeps the whole report)` : 'teams no longer keeps its report.'
  return summary || 'It sent no report.'
}

/**
 * A report one of the agent's own agents sent back, as the conversation draws it (the user, 2026-11-27: "when an agent
 * finishes, a message should be rendered in the main screen with the handoff/feedback/whatever, so i can click and
 * expand"): who sent it and its summary on one row, and the whole report as Markdown under it on request.
 */
function AgentReport({ step }: { step: Extract<Step, { kind: 'report' }> }) {
  const whole = useWhole(step.key)
  const block = useBlock('other', step.key)
  const opens = Boolean(step.text.trim() || step.file || step.summary)
  const open = opens && block.open
  // One that came back in a group has its report read from where teams keeps it, as its row opens.
  const kept = useKeptReport(step.file, open && !step.text.trim())
  const text = whole.text ?? (step.text || (kept.state === 'read' ? kept.text : ''))
  return (
    <div data-step-detail={step.key} data-step-report={open ? text ? 'read' : kept.state : 'closed'} className="flex flex-col gap-1">
      <FoldRow icon={MessageSquareText} open={open} onToggle={opens ? block.toggle : undefined} failed={!step.ok}>
        <span className="shrink-0 font-medium">{step.from}</span>
        <span className="shrink-0 text-muted-foreground">{step.ok ? 'completed' : 'failed'}</span>
        {step.summary ? <span className="min-w-0 flex-1 truncate text-[12px] text-muted-foreground" title={step.summary}>{step.summary}</span> : null}
        {step.elapsedMs !== undefined && <span className="shrink-0 text-[11px] text-muted-foreground">{duration(step.elapsedMs)}</span>}
        {step.tokens !== undefined && <span className="shrink-0 text-[11px] text-muted-foreground">{step.tokens.toLocaleString('en-US')} tokens</span>}
      </FoldRow>
      {open ? (
        <div data-step-output-state={whole.text !== null ? 'read' : undefined} className="ml-[22px] max-w-[88%] rounded-2xl bg-surface-2 px-3.5 py-2.5 text-[14px] leading-relaxed break-words">
          {text ? <GrowingMarkdown text={text} whole /> : <p className="text-muted-foreground">{withoutReport(kept, step.summary)}</p>}
          <CutNote whole={whole} />
        </div>
      ) : null}
    </div>
  )
}

/** What shows next of words being written: as the main chat's reply, whole lines and words, with no mark shown open. */
const revealNext = (all: string, shown: string) => nextReveal(all, shown, false)

/**
 * What the agent said, as Markdown. While it is being written it grows as the main chat's reply does (`stream-buffer.ts`):
 * a few whole words at a time, code as it comes, and no Markdown mark before it closes. A completed message parses whole.
 */
function Says({ text, writing }: { text: string; writing: boolean }) {
  const shown = usePaced(text, writing, revealNext, revealedNow)
  return (
    <div className={TRANSCRIPT_PROSE}>
      <GrowingMarkdown text={shown} whole={!writing} />
    </div>
  )
}

/** Seconds as the canvas says them: 8s, 1m 05s. */
function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  return seconds < 60 ? `${seconds}s` : `${Math.floor(seconds / 60)}m ${String(seconds % 60).padStart(2, '0')}s`
}

function ElapsedTime({ started }: { started: number }) {
  return duration(useNow(true) - started)
}

/**
 * How a call stands, in a word and a mark. A running one breathes and counts its time. One that finished with a
 * `warning` (a call inside it that did not pass) carries the warning mark in the tick's place, the warning its title.
 */
export function StateMark({ state, time, exitCode, warning }: { state: CallState; time?: EntryTime; exitCode?: number; warning?: string }) {
  if (state === 'running') {
    return (
      <span className="flex shrink-0 items-center gap-1.5 text-[11px] opacity-70 tabular-nums">
        <span className="aa-running size-1.5 rounded-full bg-current" aria-hidden="true" />
        {time?.started !== undefined ? <ElapsedTime started={time.started} /> : 'running'}
      </span>
    )
  }
  if (state === 'failed' || state === 'stopped') {
    return (
      <span className="flex shrink-0 items-center gap-1 text-[11px] font-medium text-bad-fg tabular-nums">
        <TriangleAlert className="size-3" aria-hidden="true" />
        {state === 'stopped' ? 'stopped' : exitCode !== undefined ? `exit ${exitCode}` : 'failed'}
      </span>
    )
  }
  const took = time?.started !== undefined && time.ended !== undefined ? duration(time.ended - time.started) : null
  return (
    <span title={warning} className={cn('flex shrink-0 items-center gap-1 text-[11px] tabular-nums', !warning && 'opacity-70')}>
      {warning ? <TriangleAlert className="size-3 text-warn-fg" aria-hidden="true" /> : <Check className="size-3 text-ok-fg" aria-hidden="true" />}
      <span className="sr-only">{warning ?? 'passed'}</span>
      {took}
    </span>
  )
}

export function LineCounts({ added, removed }: { added: number; removed: number }) {
  const description = `${added} ${added === 1 ? 'line' : 'lines'} added, ${removed} ${removed === 1 ? 'line' : 'lines'} removed`
  return (
    <span className="shrink-0 font-mono text-[11px] tabular-nums" title={description}>
      <span className="sr-only">{description}</span>
      <span aria-hidden="true" className="text-ok-fg">+{added}</span> <span aria-hidden="true" className="text-bad-fg">−{removed}</span>
    </span>
  )
}

/** A count in a row. A new one takes the old one's place at once. */
function Count({ value }: { value: number }) {
  return <span className="tabular-nums">{value}</span>
}

/** Optical inset from the card edge for live and saved replies. */
export const TRANSCRIPT_PROSE = 'ml-[3px] max-w-[92%] text-[15px] leading-relaxed break-words'

/** Codemode's inset ring and tint, shared by transcript cards. */
export const ACTIVITY_FRAME = 'aa-card aa-glow rounded-xl bg-[color-mix(in_oklab,var(--hb-code)_4%,transparent)] [--aa-glow:var(--hb-code)]'
const ROW = 'flex min-w-0 items-center gap-2 rounded-xl px-2.5 py-1.5 text-left text-[13px]'

/** The row a group folds into. A surrounding card can supply its frame. */
export function FoldRow({ icon: Icon, open, onToggle, children, failed = false, inFrame = false, group }: { group?: readonly string[]; inFrame?: boolean; icon: LucideIcon; open: boolean; onToggle?: (press: MouseEvent<HTMLButtonElement>) => void; children: ReactNode; failed?: boolean }) {
  const content = (
    <>
      <Icon className={cn('size-3.5 shrink-0', failed ? 'text-bad-fg' : 'text-muted-foreground')} aria-hidden="true" />
      <span className="flex min-w-0 flex-1 items-baseline gap-1.5 truncate">{children}</span>
      {onToggle ? <ChevronRight className={cn('size-3.5 shrink-0 text-muted-foreground transition-transform duration-[220ms] ease-[cubic-bezier(0.23,1,0.32,1)]', open && 'rotate-90')} aria-hidden="true" /> : null}
    </>
  )
  const look = cn(ROW, !inFrame && ACTIVITY_FRAME)
  if (!onToggle) return <div className={look}>{content}</div>
  return (
    <button type="button" data-step-toggle data-step-group={group?.join('\n')} aria-expanded={open} onClick={onToggle} className={cn(look, 'transition-colors duration-[160ms] ease-[ease] hover:bg-tone-1')}>
      {content}
    </button>
  )
}

/** A list that opens under its row, all of it at once. */
function Opened({ children }: { children: ReactNode[] }) {
  return (
    // Lined up under the row's words, past its icon. The times of its items reach back past the indent (Stamp.tsx).
    <ul className="flex flex-col gap-1 pl-[22px] [--aa-indent:22px]">
      {children.map((child, index) => (
        <li key={index} className="min-w-0">
          {child}
        </li>
      ))}
    </ul>
  )
}

/** Each successful command joins the expandable count as soon as it finishes (021 A3, A4). */
function ShellGroup({ id, commands, timeOf }: { id: string; commands: Command[]; timeOf: TimeOf }) {
  const { open, toggle } = useBlock('shell', id)
  if (commands.length === 1) return <CommandOrProof command={commands[0]!} time={timeOf(commands[0]!.id)} />
  const { folded, open: shown } = foldOf(commands)
  return (
    <div className="flex flex-col gap-1.5">
      {folded.length ? (
        <div className={cn(ACTIVITY_FRAME, 'flex flex-col')}>
          <div className="relative flex flex-col">
            <RowStamp at={folded[0]!.at} line="row" />
            <FoldRow group={folded.map(command => command.id)} inFrame icon={SquareTerminal} open={open} onToggle={toggle}>
              <span className="shrink-0 font-medium">
                <Count value={folded.length} /> {folded.length === 1 ? 'command' : 'commands'}
              </span>
              <span className="truncate text-[12px] text-muted-foreground">
                {folded.map((command, index) => (
                  <Fragment key={command.id}>
                    {index ? ' · ' : null}
                    <CommandWords command={command.command} running={false} />
                  </Fragment>
                ))}
              </span>
            </FoldRow>
          </div>
          {open ? <Opened>{folded.map((command) => <CommandCard key={command.id} command={command} time={timeOf(command.id)} />)}</Opened> : null}
        </div>
      ) : null}
      <div className="relative flex flex-col gap-1.5 empty:hidden">
        <Arrivals>
          {shown.map((command) => (
            <ShownCommand key={command.id} command={command} time={timeOf(command.id)} />
          ))}
        </Arrivals>
      </div>
    </div>
  )
}

/** A command out of the fold. One that starts after its group was drawn arrives as a step does. */
function ShownCommand({ command, time }: { command: Command; time?: EntryTime }) {
  return (
    <div className={useArrival()}>
      <CommandOrProof command={command} time={time} />
    </div>
  )
}

/**
 * A command as its row says it (command-label.ts): what it does in bold, then the command after any leading `cd`, in one
 * line, as "**Testing** bun test a.test.ts". One it does not know is its line as it is. `whole` shows every line of the
 * command as the agent wrote it. The command is grayer than what it does (the user, 2026-12-03: "'Run tests' should still
 * be white, but the rest a bit grayer. for all commands", and "We dont need the ':', if is bold and have a bit more gap
 * in there, 3px more").
 */
function CommandWords({ command, running, whole = false }: { command: string; running: boolean; whole?: boolean }) {
  const named = nameCommand(command)
  const line = <code className="font-mono opacity-60">{whole ? command : shortCommand(named?.rest ?? command)}</code>
  if (!named) return line
  return (
    <>
      <span className="mr-[3px] font-semibold">{running ? named.running : named.done}</span> {line}
    </>
  )
}

/**
 * A command, or, for `hobkin proof check`, the run it started (050-tla-proofs). A check that ended with no run to show
 * is the command it was, so what it printed can still be read.
 */
function CommandOrProof({ command, time }: { command: Command; time?: EntryTime }) {
  const spec = proofCheckOf(command.command)
  return spec ? <ProofCommand command={command} time={time} spec={spec} /> : <CommandCard command={command} time={time} />
}

function ProofCommand({ command, time, spec }: { command: Command; time?: EntryTime; spec: string }) {
  const run = useCheckRun(spec, command.at ?? time?.started, command.output)
  if (!run && command.state !== 'running') return <CommandCard command={command} time={time} />
  return (
    <div data-step-detail={command.id} data-step-proof className="relative min-w-0">
      <RowStamp at={command.at} line="card" />
      <ProofCheckStep run={run} spec={spec} />
    </div>
  )
}

/** The size and look of the step view's small presses, as CodeText's MoreButton draws them. */
const PRESS = 'rounded-full px-2 py-0.5 text-[11px] font-medium opacity-70 transition-opacity duration-[160ms] ease-[ease] hover:opacity-100'

interface Whole {
  /** How long the output is in all, when the feed cut it to its ends. Null when it holds it whole. */
  length: number | null
  /** The whole text, once read. */
  text: string | null
  state: CutState
  read: () => void
}

/**
 * An output the feed cut to its ends (`outputLength`), by its entry's id: how long it is in all, and its whole text once
 * a press read it from the run's saved session. The text is kept only while the part showing it is drawn.
 */
function useWhole(id: string): Whole {
  const job = useContext(StepJob)
  const length = cutOf(useContext(StepEntries).find((entry) => entry.id === id))
  const [read, setRead] = useState<{ text: string | null } | null>(null)
  const [reading, setReading] = useState(false)
  const drawn = useRef(true)
  useEffect(() => {
    drawn.current = true
    return () => {
      drawn.current = false
    }
  }, [])

  const start = () => {
    if (!job || reading) return
    setReading(true)
    void wholeOutput(job, id).then((text) => {
      if (!drawn.current) return
      setRead({ text })
      setReading(false)
    })
  }
  const state: CutState = !job || (read && read.text === null) ? 'unsaved' : reading ? 'reading' : 'cut'
  return { length, text: read?.text ?? null, state, read: start }
}

/** Under an output the feed cut: how much there is in all, and a press that reads all of it. It keeps its size while it reads. */
function CutNote({ whole }: { whole: Whole }) {
  if (whole.length === null || whole.text !== null) return null
  const words = cutWords(whole.length, whole.state)
  if (whole.state === 'cut') {
    return (
      <button type="button" data-step-full-output onClick={whole.read} className={PRESS}>
        {words}
      </button>
    )
  }
  return (
    <span aria-live="polite" className="rounded-full px-2 py-0.5 text-[11px] font-medium opacity-70">
      {words}
    </span>
  )
}

/** One command: its line, its state and time, and, once opened by its line, the last of its output, all of which opens on request. */
function CommandCard({ command, time }: { command: Command; time?: EntryTime }) {
  // Its own, apart from the group's fold, whose step is keyed by the group's first command.
  const { open: shown, toggle: toggleShown } = useBlock('shell', `command:${command.id}`)
  const { open: all, toggle, box } = useUnfold<HTMLDivElement>()
  const whole = useWhole(command.id)
  const tail = shown && whole.text === null ? tailOf(command.output, all ? Number.MAX_SAFE_INTEGER : command.state === 'done' ? DONE_LINES : TAIL_LINES) : null
  const lines = command.command.split('\n')
  const isBrowserCmd = nameCommand(command.command)?.running === 'Hobkin Browser'
  const Icon = isBrowserCmd ? Globe : SquareTerminal
  return (
    <div
      ref={box}
      data-step-detail={command.id}
      {...liveIf(command.state === 'running')}
      className={cn(ACTIVITY_FRAME, 'min-w-0')}
    >
      <RowStamp at={command.at} line="row" />
      <button
        type="button"
        data-step-toggle
        aria-expanded={shown}
        onClick={toggleShown}
        className={cn(ROW, 'w-full transition-colors hover:bg-tone-1')}
      >
        <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        <span className={cn('min-w-0 flex-1 text-[13px]', shown ? 'break-words whitespace-pre-wrap' : 'flex items-center gap-1 [&>code]:truncate [&>span]:shrink-0')}>
          <CommandWords command={command.command} running={command.state === 'running'} whole={shown} />
        </span>
        <span className="flex shrink-0 items-center">
          {command.lookup ? <span className="text-[11px] text-muted-foreground">{command.lookup} · exit {command.exitCode}</span> : <StateMark state={command.state} time={time} exitCode={command.exitCode} />}
        </span>
        <ChevronRight aria-hidden="true" className={cn('size-3.5 shrink-0 text-muted-foreground', shown && 'rotate-90')} />
      </button>
      {shown && whole.text !== null ? (
        // The whole output, read from the run's saved session, opens two hundred lines a press as a big read does.
        <div data-step-output-state="read" className="px-3.5 pb-2.5">
          <CodeText unframed text={whole.text} language={null} label={`Output of ${lines[0]}`} />
        </div>
      ) : tail && (tail.lines.length || command.failure) ? (
        <div className="px-3.5 pb-2.5">
          {tail.hidden && !all ? <p className="mb-0.5 text-[11px] opacity-50">{tail.hidden === 1 ? '1 line above' : `${tail.hidden.toLocaleString('en-US')} lines above`}</p> : null}
          {tail.lines.length ? (
            <div {...{ [BOX]: '' }} className="aa-box scroll-quiet">
              <pre className="font-mono text-[12px] leading-[1.6] [overflow-wrap:anywhere] whitespace-pre-wrap opacity-75">{tail.lines.join('\n')}</pre>
            </div>
          ) : null}
          {command.failure ? <p className={cn('mt-1 font-mono text-[12px]', command.lookup ? 'text-muted-foreground' : 'text-bad-fg')}>{command.failure}</p> : null}
          {tail.hidden || all || whole.length !== null ? (
            <p className="mt-1.5 flex items-center gap-1">
              {tail.hidden || all ? <MoreButton open={all} count={tail.lines.length + tail.hidden} onToggle={toggle} /> : null}
              <CutNote whole={whole} />
            </p>
          ) : null}
        </div>
      ) : null}
    </div>
  )
}

/**
 * A file the agent changed (021 A1, A2): the review's own diff, with syntax colors, added and removed lines tinted
 * and the words that changed marked. It arrives as its one row and opens to this when pressed, unless Settings says it arrives open. Edits to one file in a row are
 * one change that updates in place, drawn in one box as Pi's code previews draw an edit: each place it changed after
 * the one before, with a quiet band where lines were left out between them. It is as tall as its lines, wrapped: a
 * long one shows its first lines across its parts and opens in place to all of them. Closed, it is its one row, and
 * nothing of its diff is worked out or drawn.
 */
function ChangeBlock({ id, change, entries }: { id: string; change: Change; entries: readonly ActivityEntry[] }) {
  const block = useBlock('change', id)
  const unfold = useUnfold<HTMLDivElement>()
  // The change grows in place: a new edit counts only the place it added or changed, and the rest are the places read.
  const read = useRef<readonly Place[]>([])
  const places = useMemo(() => placesOf(change, read.current), [change])
  useEffect(() => {
    read.current = places
  }, [places])
  const additions = places.reduce((sum, place) => sum + place.additions, 0)
  const deletions = places.reduce((sum, place) => sum + place.deletions, 0)
  // One present verb, the same while it runs and once done.
  const verb = change.whole !== null ? 'Write' : 'Edit'
  const hasDetails = places.length > 0 || change.failures.length > 0
  const shown = block.open && hasDetails
  return (
    <div data-step-detail={id} data-step-detail-entries={entries.map(entry => entry.id).join('\n')} ref={unfold.box} className={cn(ACTIVITY_FRAME, 'flex min-w-0 flex-col gap-1.5')}>
      <FoldRow inFrame icon={FilePenLine} open={shown} onToggle={hasDetails ? block.toggle : undefined} failed={change.state === 'failed'}>
        <ToolName name={change.whole !== null ? 'write' : 'edit'} className="shrink-0 font-medium">{change.state === 'failed' ? 'Could not change' : change.state === 'stopped' ? 'Stopped editing' : verb}</ToolName>
        <FilePath path={change.path} className="font-mono text-[12px]" />
        {additions || deletions ? <LineCounts added={additions} removed={deletions} /> : null}
        {change.calls > 1 ? <span className="shrink-0 text-[11px] text-muted-foreground">{change.calls} edits</span> : null}
      </FoldRow>
      {shown && places.length ? <ChangeDiffs places={places} unfold={unfold} /> : null}
      {shown && change.failures.map((failure, index) => (
        <p key={index} className="flex items-start gap-1.5 pl-[22px] text-[12px] text-bad-fg">
          <TriangleAlert className="mt-0.5 size-3 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words whitespace-pre-wrap">{failure}</span>
        </p>
      ))}
    </div>
  )
}

/**
 * An open change's diff, in one box, and the press that shows more of a long one. Drawn only while the change is open,
 * so a closed change works out no diff and no rows, asks for no colors and watches nothing for being near the view.
 */
function ChangeDiffs({ places, unfold }: { places: readonly Place[]; unfold: Unfold<HTMLDivElement> }) {
  const { open, presses, toggle, more, box } = unfold
  // Colored only once in or near view: a page's changes far above it wait until they are scrolled to.
  const near = useNear(box)
  // A new edit diffs only the place it added or changed, and the rest are the parts drawn.
  const drawn = useRef<readonly Part[]>([])
  const parts = useMemo(() => diffsOf(places, drawn.current), [places])
  useEffect(() => {
    drawn.current = parts
  }, [parts])
  // A big change opens two hundred lines a press: its rows are drawn as they are asked for, never all at once.
  const preview = previewOf(parts.map((part) => part.rows), presses)
  return (
    <>
      <div className="aa-diff overflow-hidden rounded-2xl" data-numbers={parts[0]!.numbered ? undefined : 'none'}>
        <div {...{ [BOX]: '' }} className="aa-box scroll-quiet bg-code-bg py-1">
          {parts.map((part, index) =>
            preview.shown[index] ? (
              <Fragment key={part.key}>
                {index > 0 ? (
                  <div className="aa-skip" role="separator" aria-label="Lines left out">
                    <span aria-hidden="true">⋯</span>
                  </div>
                ) : null}
                <ChangeDiff file={part.file} diff={part.diff} rows={preview.shown[index]!} near={near} />
              </Fragment>
            ) : null,
          )}
        </div>
      </div>
      {preview.foldable ? (
        <p>
          <MoreButton open={open} count={parts.reduce((sum, part) => sum + part.lines, 0)} onToggle={toggle} onMore={more} left={preview.left} next={preview.next} />
        </p>
      ) : null}
    </>
  )
}

const LOOK_ICON: Record<LookKind, LucideIcon> = { read: FileText, search: Search, list: FolderOpen, fetch: Globe }
const LOOK_WORDS: Record<LookKind, [running: string, done: string, failed: string]> = {
  read: ['Read', 'Read', 'Could not read'],
  search: ['Search for', 'Search for', 'Could not search for'],
  list: ['List', 'List', 'Could not list'],
  fetch: ['Fetch', 'Fetch', 'Could not fetch'],
}

/** A read or a listing is about a path, which is cut from its front. A search's pattern and a fetch's address are cut at their end. */
const aboutPath = (kind: LookKind) => kind === 'read' || kind === 'list'

/** One read or search, named by what it was about. */
function LookLine({ look }: { look: Look }) {
  const name = useContext(StepEntries).find(entry => entry.id === look.id)?.name ?? look.kind
  const [running, done, failed] = LOOK_WORDS[look.kind]
  const words = look.state === 'running' ? running : look.state === 'failed' ? failed : done
  return (
    <span className="flex min-w-0 flex-col">
      <span className="flex min-w-0 items-baseline gap-1.5">
        {/* The verb in its tool's color and the path plain, as an edit's row says it (the user, 2026-12-03: "my read is not colored anymore"). */}
        {look.state === 'failed' ? <span className="shrink-0 text-bad-fg">{words}</span> : <ToolName name={name} className="shrink-0">{words}</ToolName>}
        {look.lines ? (
          // The part read follows its path as an editor names it, host.ts:1184-1238, with the lines in their own color.
          <span className="flex min-w-0 items-baseline font-mono text-[12px]">
            <FilePath path={look.what} />
            <span className="shrink-0">:<span style={{ color: RANGE_COLOR }}>{look.lines}</span></span>
          </span>
        ) : aboutPath(look.kind) ? (
          <FilePath path={look.what} className="font-mono text-[12px]" />
        ) : (
          <code className="truncate font-mono text-[12px]">{look.what}</code>
        )}
        {look.where ? <span className="shrink-0 text-[12px] text-muted-foreground">{look.where}</span> : null}
        {look.state === 'running' ? <span className="aa-running size-1.5 shrink-0 self-center rounded-full bg-current opacity-70" aria-hidden="true" /> : null}
      </span>
      {look.failure ? <span className="truncate text-[12px] text-bad-fg">{look.failure}</span> : null}
    </span>
  )
}

/** What a read gave back, as a preview of the file in its colors that opens to the rest. */
function ReadText({ look, className }: { look: Look; className: string }) {
  const whole = useWhole(look.id)
  if (!look.text) return null
  return (
    <div data-step-output-state={whole.text !== null ? 'read' : undefined} className={className}>
      {whole.text !== null ? (
        <CodeText unframed text={whole.text} language={languageOf(look.what)} from={look.from} label={`What ${look.what} holds`} />
      ) : (
        <>
          <CodeText unframed text={look.text} language={languageOf(look.what)} from={look.from} label={`What ${look.what} holds`} note={look.notice} />
          <CutNote whole={whole} />
        </>
      )}
    </div>
  )
}

/** One read or search in an opened list: its line, which opens to what a read gave back. */
function LookItem({ look }: { look: Look }) {
  // Its own, apart from the row of reads it is listed under, whose step is keyed by the first read.
  const { open, toggle } = useBlock('looks', `look:${look.id}`)
  if (!look.text) {
    return (
      <div data-step-detail={look.id} className="relative py-0.5 text-[13px]">
        <RowStamp at={look.at} line="item" />
        <LookLine look={look} />
      </div>
    )
  }
  return (
    <div data-step-detail={look.id} className="relative flex flex-col gap-1 py-0.5 text-[13px]">
      <RowStamp at={look.at} line="item" />
      <button
        type="button"
        data-step-toggle
        aria-expanded={open}
        onClick={toggle}
        className="-mx-1.5 min-w-0 rounded-lg px-1.5 text-left transition-colors duration-[160ms] ease-[ease] hover:bg-tone-1"
      >
        <LookLine look={look} />
      </button>
      {open ? <ReadText look={look} className="pb-1" /> : null}
    </div>
  )
}

/** Reads and searches in a row (021 A7): one row that says how many, and opens to the list of what was read. */
function Looks({ id, looks }: { id: string; looks: Look[] }) {
  const { open, toggle } = useBlock('looks', id)
  const failed = looks.filter((look) => look.state === 'failed').length
  const latest = looks.at(-1)!
  const entries = useContext(StepEntries)
  const names = useMemo(() => readNames(looks), [looks])
  // Each verb takes the color of the tool that did the first look of its kind.
  const toolOf = (kind: LookKind) => {
    const first = looks.find((look) => look.kind === kind)
    return entries.find((entry) => entry.id === first?.id)?.name ?? kind
  }
  if (looks.length === 1) {
    return (
      <div data-step-detail={latest.id} className={cn(ACTIVITY_FRAME, 'flex flex-col gap-1')}>
        <FoldRow inFrame icon={LOOK_ICON[latest.kind]} open={open && Boolean(latest.text)} onToggle={latest.text ? toggle : undefined} failed={failed > 0}>
          <LookLine look={latest} />
        </FoldRow>
        {open ? <ReadText look={latest} className="" /> : null}
      </div>
    )
  }
  return (
    <div className={cn(ACTIVITY_FRAME, 'flex flex-col gap-1')}>
      <FoldRow group={looks.map(look => look.id)} inFrame icon={LOOK_ICON[latest.kind]} open={open} onToggle={toggle}>
        <span className="shrink-0 font-medium">
          {looksParts(looks).map((part, index) =>
            part.kind === 'verb' ? (
              <ToolName key={index} name={toolOf(part.look)}>{part.text}</ToolName>
            ) : part.kind === 'count' ? (
              <span key={index} style={{ color: COUNT_COLOR }}>{part.text}</span>
            ) : (
              <Fragment key={index}>{part.text}</Fragment>
            ),
          )}
        </span>
        {failed ? <span className="shrink-0 text-[12px] text-bad-fg">{failed === 1 ? '1 failed' : `${failed} failed`}</span> : null}
        {names.length ? <FittingFiles files={names} quiet className="font-mono text-[12px]" /> : null}
        {latest.state === 'running' ? <RunningLook look={latest} /> : null}
      </FoldRow>
      {open ? (
        <Opened>
          {looks.map((look) => (
            <LookItem key={look.id} look={look} />
          ))}
        </Opened>
      ) : null}
    </div>
  )
}

/** The read or search still running in a folded group, after the group's count. */
function RunningLook({ look }: { look: Look }) {
  const words = LOOK_WORDS[look.kind][0]
  if (!aboutPath(look.kind)) {
    return (
      <span className="truncate text-[12px] text-muted-foreground">
        {words} {look.what}
      </span>
    )
  }
  return (
    <span className="flex min-w-0 items-baseline text-[12px] text-muted-foreground">
      <span className="shrink-0 whitespace-pre">{words} </span>
      <FilePath path={look.what} />
    </span>
  )
}

/** A finished tool's summary and expandable output. */
function OtherTool({ id, name, summary, state, output, failure, time }: { id: string; name: string; summary: string; state: CallState; output: string; failure?: string; time?: EntryTime }) {
  const whole = useWhole(id)
  const running = state === 'running'
  const block = useBlock('other', id)
  const opens = Boolean(output.trim() || failure)
  const open = opens && block.open
  const browser = isBrowserTool(name)
  return (
    <div data-step-detail={id} {...liveIf(running)} className={cn(ACTIVITY_FRAME, 'flex min-w-0 flex-col')}>
      <FoldRow inFrame icon={browser ? Globe : Wrench} open={open} onToggle={opens ? block.toggle : undefined} failed={state === 'failed'}>
        {browser ? (
          <ToolName name={name} className="shrink-0 font-medium">Hobkin Browser</ToolName>
        ) : (
          <ToolName name={name} className="shrink-0 font-mono text-[13px] font-semibold" />
        )}
        {summary ? <code className="truncate text-[12px]" title={summary}>{summary}</code> : null}
        <span className="ml-auto">
          <StateMark state={state} time={time} />
        </span>
      </FoldRow>
      {(open || (browser && state === 'failed')) && failure ? <p className="px-2.5 pb-2 pl-[30px] text-[12px] break-words whitespace-pre-wrap text-bad-fg">{failure}</p> : null}
      {open && !failure ? (
        <div data-step-output-state={whole.text !== null ? 'read' : undefined} className="pb-2">
          <CodeText unframed text={whole.text ?? output} most={8} language={null} label={`Output of ${name}`} />
          <CutNote whole={whole} />
        </div>
      ) : null}
    </div>
  )
}

/**
 * A finished codemode script: one row with its status and tool-call counts, which opens to those calls in order,
 * each drawn as its own step, followed by the script's output and source.
 */
function CodemodeStep({ step, timeOf }: { step: Extract<Step, { kind: 'codemode' }>; timeOf: TimeOf }) {
  const { entries, state, calls } = step
  const { open, toggle } = useBlock('other', step.key)
  const entry = entries[0]!
  const { words, warning } = useMemo(() => {
    const model = codemodeOf(entries[0]!, state === 'stopped', entries.slice(1))
    return { words: codemodeWords(model), warning: codemodeWarning(model) }
  }, [entries, state])
  return (
    <div {...liveIf(state === 'running')} className={cn(ACTIVITY_FRAME, 'flex flex-col gap-1.5')}>
      <FoldRow group={entries.map(entry => entry.id)} inFrame icon={Braces} open={open} onToggle={toggle} failed={state === 'failed'}>
        <span className="shrink-0 font-medium">Run</span>
        <ToolName name="codemode" className="shrink-0 font-mono text-[12px]" />
        <CodemodeLine words={words} />
        <span className="ml-auto">
          <StateMark state={state} time={timeOf(entry.id)} warning={warning ?? undefined} />
        </span>
      </FoldRow>
      {open ? (
        <div className="flex flex-col gap-2 pr-2.5 pb-2.5">
          {calls.length ? <ScriptCalls calls={calls} timeOf={timeOf} /> : null}
          <CodemodeCall unframed entry={entry} ended={state === 'stopped'} calls={entries.slice(1)} />
        </div>
      ) : null}
    </div>
  )
}

/**
 * The tool calls a codemode script made, in order, under its row's words. A call that comes while they are open arrives
 * as a step does. Each has its time beside it, as its own step would; a command's card stamps itself.
 */
function ScriptCalls({ calls, timeOf }: { calls: readonly Step[]; timeOf: TimeOf }) {
  return (
    <ol aria-label="Tool calls the script made" className="flex flex-col gap-1.5 pl-[22px] [--aa-indent:22px]">
      <Arrivals>
        {calls.map((call) => (
          <ScriptCall key={call.key} step={call} timeOf={timeOf} />
        ))}
      </Arrivals>
    </ol>
  )
}

const ScriptCall = memo(
  function ScriptCall({ step, timeOf }: { step: Step; timeOf: TimeOf }) {
    return (
      <li data-script-step={step.key} data-script-entries={step.entries.map(entry => entry.id).join('\n')} className={cn('relative min-w-0', useArrival())}>
        {step.kind === 'shell' ? null : <RowStamp at={atOf(step)} line="row" />}
        <StepBody step={step} timeOf={timeOf} ended={false} />
      </li>
    )
  },
  (before, after) => before.timeOf === after.timeOf && sameStep(before.step, after.step),
)

/**
 * The file names that fit after a row's words on one line, " · a.ts, b.ts +2 more". `quiet` is for a row whose words
 * already count the files: where not even one name fits it says nothing rather than "+3 more".
 */
function FittingFiles({ files, quiet = false, className }: { files: readonly string[]; quiet?: boolean; className?: string }) {
  const labels = useMemo(() => fileLabels(files).map((label, index) => (quiet && index === 0 ? '' : ` · ${label}`)), [files, quiet])
  const box = useRef<HTMLSpanElement>(null)
  const probe = useRef<HTMLSpanElement>(null)
  const [visible, setVisible] = useState(0)
  useLayoutEffect(() => {
    const target = box.current
    const measure = probe.current
    if (!target || !measure) return
    const fit = () => setVisible(fittingFileLabel(Array.from(measure.children, child => child.getBoundingClientRect().width), target.getBoundingClientRect().width))
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(target)
    observer.observe(measure)
    return () => observer.disconnect()
  }, [labels])
  return <span ref={box} className={cn('relative flex-1 overflow-hidden whitespace-pre', quiet ? 'min-w-0' : 'min-w-max', className)}>
    {/* Keep a non-empty zero-width strut when `quiet` makes `labels[0]` empty, so the flex item never collapses to 0px height. */}
    <span aria-hidden="true" className="invisible">{labels[0] || '\u200B'}</span>
    <span className="absolute inset-0 truncate">{labels[Math.min(visible, labels.length - 1)]}</span>
    <span ref={probe} aria-hidden="true" className="pointer-events-none invisible absolute top-0 left-0 flex w-max flex-col items-start">
      {labels.map((label, index) => <span key={index}>{label}</span>)}
    </span>
  </span>
}

/**
 * What a codemode row says after its name, in one line: the script's own end, how many tool calls it made and how
 * they ended, then the tool tally and files read. The detail truncates rather than wrapping the card.
 */
function CodemodeLine({ words }: { words: CodemodeWords }) {
  const { script, calls } = words
  if (!script && !calls) return null
  return (
    <span title={codemodeText(words)} className="flex min-w-0 flex-1 basis-0 items-baseline overflow-hidden text-[12px] whitespace-nowrap text-muted-foreground">
      <span className="min-w-0 shrink-0 max-w-full truncate">
        {script ? (
          <>
            {'· '}
            <span className="text-bad-fg">{script}</span>
          </>
        ) : null}
        {calls ? (
          <>
            {script ? ' · ' : '· '}
            {calls.count}
            {calls.passed ? `, ${calls.passed}` : ''}
            {calls.unfinished ? `, ${calls.unfinished}` : ''}
            {calls.failed ? (
              <>
                {', '}
                <span className="text-bad-fg">{calls.failed}</span>
              </>
            ) : null}
          </>
        ) : null}
      </span>
      {calls?.names ? <span className="shrink-0 text-bad-fg">: {calls.names}</span> : null}
      {calls?.tally ? <span className="min-w-0 truncate whitespace-pre">{' · '}{calls.tally.split(', ').map((label, index) => <TallyLabel key={label} label={label} first={index === 0} />)}</span> : null}
      {calls?.files?.length ? <FittingFiles files={calls.files} /> : null}
    </span>
  )
}

/** One tool in a script's tally, "3 read": the number in the count's gold and the name in its tool's color, as a group of reads says it. */
function TallyLabel({ label, first }: { label: string; first: boolean }) {
  const [, count, name = label] = /^(?:(\d+) )?(.+)$/.exec(label) ?? []
  return (
    <>
      {first ? '' : ', '}
      {count ? <><span style={{ color: COUNT_COLOR }}>{count}</span> </> : null}
      <ToolName name={name}>{name}</ToolName>
    </>
  )
}
