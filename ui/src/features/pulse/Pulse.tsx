import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { MAIN_PULSE, pulseLine, pulsesOf, type PulseTone, type RunPulse } from '#shared/protocol/pulse.ts'
import { useStill } from '@/app/still.ts'
import { mainTimeOf, useAgentActivityOf, type AgentActivity } from '@/features/agent-activity/use-agent-activity.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { mainActivityOf } from '@/features/main-agent/mind.ts'
import { useSettings } from '@/features/settings/store.ts'
import { readWorkingVerbs, verbsOf } from '@/features/settings/working-verbs.ts'
import { useHost, useHostEqual, type HostState } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import './pulse.css'
import { actionOf, sameWaiting, settleAction, waitingOn, workingLineOf, type Settled, type Waiting } from './working-line.ts'

const TONE_TEXT: Record<PulseTone, string | undefined> = { plain: undefined, warn: 'text-warn-fg', bad: 'text-bad-fg' }

/** The pulse the window's snapshot carries for `run`, or null while it carries none. */
export function usePulse(run: string | null): RunPulse | null {
  return useHost((state) => {
    const pulses = pulsesOf(state.snapshot)
    return run !== null && Object.hasOwn(pulses, run) ? pulses[run]! : null
  })
}

/**
 * One run's working line while the host sends its pulse (`054-working-line`): `Working… (7m 7s · ↓ 30.0k tokens)`,
 * then the quiet notice in its tone. Without a pulse it shows `fallback`, what the place showed before. It is inline
 * text with tabular figures, so it sits in any one line slot and its container decides where it is cut. A narrow slot
 * asks for `noticeFirst`, so a run that went quiet says so before the line is cut. `after` follows the line, for a
 * place that goes on showing what it showed before.
 */
interface PulseProps {
  run: string | null
  fallback: ReactNode
  className?: string
  noticeFirst?: boolean
  after?: ReactNode
  /** Only the phase, `Working…`: the time and the count are left to a hover. */
  phaseOnly?: boolean
}

export function Pulse({ run, fallback, className, noticeFirst = false, after = null, phaseOnly = false }: PulseProps) {
  const pulse = usePulse(run)
  if (!pulse) return <>{fallback}</>

  return (
    <>
      <PulseWords pulse={pulse} className={className} noticeFirst={noticeFirst} phaseOnly={phaseOnly} />
      {after}
    </>
  )
}

/** The line itself: the one part that counts the seconds, so only it draws again each second. */
function PulseWords({ pulse, className, noticeFirst, phaseOnly }: { pulse: RunPulse; className?: string; noticeFirst: boolean; phaseOnly: boolean }) {
  const now = useNow(true)
  const { words, phase, notice, tone } = pulseLine(pulse, now)
  const quiet = notice ? <span className={TONE_TEXT[tone]}>{notice}</span> : null

  return (
    <span className={cn('tabular-nums', className)}>
      {quiet && noticeFirst ? <>{quiet} · </> : null}
      {phaseOnly ? phase : words}
      {quiet && !noticeFirst ? <> · {quiet}</> : null}
    </span>
  )
}

const waitingOfRun = (activity: AgentActivity | null): Waiting | null => (activity && !activity.ended ? waitingOn(activity.entries, activity.timeOf) : null)

let mainHeld: { entries: readonly ActivityEntry[] | null; waiting: Waiting | null } = { entries: null, waiting: null }

/** What the main turn waits on, worked out once for each list of its steps. */
function mainWaiting(state: HostState): Waiting | null {
  const entries = mainActivityOf(state.snapshot)
  if (entries !== mainHeld.entries) mainHeld = { entries, waiting: entries ? waitingOn(entries, mainTimeOf) : null }
  return mainHeld.waiting
}

const noWaiting = (): Waiting | null => null

/** The command the turn waits on, the main turn's for `MAIN_PULSE` and else the run's. It draws again only when that changes. */
function useWaiting(run: string | null): Waiting | null {
  const main = run === MAIN_PULSE
  const ofRun = useAgentActivityOf(main ? null : run, waitingOfRun, { same: sameWaiting })
  const ofMain = useHostEqual(main ? mainWaiting : noWaiting, sameWaiting)
  return main ? ofMain : ofRun
}

/**
 * The working line over a talk box, for the main turn (`MAIN_PULSE`) or a run (working-line.ts): a verb for what the agent
 * is doing, thinking, running a command or working, from the lists Settings keeps; then the time, the tokens and the quiet
 * notice. What a command is shows on its own row. Without a pulse it shows `fallback`, what the place showed before.
 */
export function WorkingPulse({ run, fallback, className }: { run: string | null; fallback: ReactNode; className?: string }) {
  const pulse = usePulse(run)
  const waiting = useWaiting(run)
  // Read as storage is read, so any shape the store holds (an earlier build's one list, or a stale store's) draws.
  const held = useSettings((state) => state.workingVerbs as unknown)
  const verbs = useMemo(() => {
    const lists = readWorkingVerbs(held)
    return { thinking: verbsOf(lists.thinking), running: verbsOf(lists.running), working: verbsOf(lists.working) }
  }, [held])
  const now = useNow(pulse !== null)
  const settled = useRef<Settled | null>(null)
  if (!pulse) {
    settled.current = null
    return <>{fallback}</>
  }
  settled.current = settleAction(settled.current, actionOf(pulse, waiting), now, pulse.startedAt)
  const { shown } = settled.current
  const line = workingLineOf({ pulse, settled: shown, verbs: verbs[shown.action], now })!
  return (
    <span className={cn('tabular-nums', className)}>
      <Verb verb={line.verb} />
      <span className="ml-1.5">{line.count}</span>
      {line.notice ? <> · <span className={TONE_TEXT[line.tone]}>{line.notice}</span></> : null}
    </span>
  )
}

/** How long each letter takes to turn before the next one does, left to right. */
const LETTER_MS = 55

/**
 * The verb, with a light sweeping across it (pulse.css). When it changes, it turns into the next one letter by letter
 * from left to right: the letters already turned are the new word's, the one turning comes in softly, and the rest are
 * still the old word's, so the word is only ever as wide as what it shows. Held still, the next takes its place at once.
 */
function Verb({ verb }: { verb: string }) {
  const still = useStill()
  const [turning, setTurning] = useState<{ from: string; to: string; at: number } | null>(null)
  const [said, setSaid] = useState(verb)
  if (verb !== said) {
    setSaid(verb)
    if (!still) setTurning({ from: turning ? turning.to : said, to: verb, at: 0 })
  }
  useEffect(() => {
    if (!turning) return
    const last = Math.max(turning.from.length, turning.to.length)
    const timer = setTimeout(() => setTurning(turning.at >= last ? null : { ...turning, at: turning.at + 1 }), LETTER_MS)
    return () => clearTimeout(timer)
  }, [turning])
  if (still) return <>{verb}</>
  if (turning) {
    const { from, to, at } = turning
    return (
      <span className="whitespace-pre" aria-label={to}>
        <span aria-hidden="true">{to.slice(0, at)}</span>
        <span key={at} aria-hidden="true" className="pulse-turn-in">{to.slice(at, at + 1)}</span>
        <span aria-hidden="true" className="opacity-70">{from.slice(at + 1)}</span>
      </span>
    )
  }
  return (
    <span className="relative inline-block">
      {verb}
      <span aria-hidden="true" className="pulse-shine">
        <span>{verb}</span>
      </span>
    </span>
  )
}
