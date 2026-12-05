import { useMemo, useRef, useState, type AnimationEvent, type CSSProperties, type ReactNode } from 'react'
import { pulseLine, pulsesOf, type PulseTone, type RunPulse } from '#shared/protocol/pulse.ts'
import { useResting, useStill } from '@/app/still.ts'
import { useAgentActivityOf, type AgentActivity } from '@/features/agent-activity/use-agent-activity.ts'
import { useNow } from '@/features/chat/use-now.ts'
import { useSettings } from '@/features/settings/store.ts'
import { readWorkingVerbs, verbsOf } from '@/features/settings/working-verbs.ts'
import { useHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import './pulse.css'
import { actionOf, restVerb, sameWaiting, settleAction, verbAt, waitingOn, workingLineOf, type SaidVerb, type Settled, type Waiting } from './working-line.ts'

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

/** The command the run waits on. It draws again only when that changes. */
function useWaiting(run: string | null): Waiting | null {
  return useAgentActivityOf(run, waitingOfRun, { same: sameWaiting })
}

/**
 * The working line over a run's talk box (working-line.ts), a durable hobkin's or a started agent's: a verb for what the agent
 * is doing, thinking, running a command or working, from the lists Settings keeps; then the time, the tokens and the quiet
 * notice. What a command is shows on its own row. Without a pulse it shows `fallback`, what the place showed before.
 */
export function WorkingPulse({ run, fallback, className, activeFallback = false }: { run: string | null; fallback: ReactNode; className?: string; activeFallback?: boolean }) {
  const pulse = usePulse(run)
  const waiting = useWaiting(run)
  // Read as storage is read, so any shape the store holds (an earlier build's one list, or a stale store's) draws.
  const held = useSettings((state) => state.workingVerbs as unknown)
  const verbs = useMemo(() => {
    const lists = readWorkingVerbs(held)
    return { thinking: verbsOf(lists.thinking), running: verbsOf(lists.running), working: verbsOf(lists.working) }
  }, [held])
  const now = useNow(pulse !== null || activeFallback)
  const resting = useResting()
  const settled = useRef<Settled | null>(null)
  const said = useRef<SaidVerb | null>(null)
  const fallbackSince = useRef<number | null>(null)
  if (!pulse) {
    settled.current = null
    if (!activeFallback) {
      fallbackSince.current = null
      said.current = null
      return <>{fallback}</>
    }
    // The main turn may have finished while child agents still work. Its pulse ends then, but this line remains active.
    fallbackSince.current ??= now
    const seed = [...(run ?? '')].reduce((value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0, 0)
    const verb = `${verbAt(verbs.thinking, 'thinking', fallbackSince.current, now, seed)}…`
    said.current = restVerb(said.current, { action: 'thinking', verb }, resting)
    return (
      <span className={cn('flex tabular-nums', className)}>
        <Verb verb={said.current.verb} rest={null} resting={resting} />
      </span>
    )
  }
  fallbackSince.current = null
  settled.current = settleAction(settled.current, actionOf(pulse, waiting), now, pulse.startedAt)
  const { shown } = settled.current
  const line = workingLineOf({ pulse, settled: shown, verbs: verbs[shown.action], now })!
  // While nobody touches the window, the verb holds for as long as the action does (working-line.ts).
  said.current = restVerb(said.current, { action: shown.action, verb: line.verb }, resting)
  const rest = (
    <>
      {line.count}
      {line.notice ? <> · <span className={TONE_TEXT[line.tone]}>{line.notice}</span></> : null}
    </>
  )
  // A row, so the verb stays whole and what follows it can glide while the verb turns, and still end in an ellipsis.
  return (
    <span className={cn('flex tabular-nums', className)}>
      <Verb verb={said.current.verb} rest={rest} resting={resting} />
    </span>
  )
}

/** The verb the line says while it turns into the next one: the word it leaves, and how wide each word is. */
interface Turn {
  from: string
  fromWidth: number
  toWidth: number
}

/**
 * The verb, with a light sweeping across it (pulse.css), and the rest of the line after it. A new verb waits for the
 * light's next pass and turns under it, left to right: ahead of the light's middle the old word, behind it the new one.
 * The rest of the line glides to where the new word ends, out before a longer word comes in and back after a shorter
 * one. The light keeps its beat, and only transforms move, so a busy window cannot make the change stutter. Held still,
 * and while nobody touches the window, no light is drawn and the next verb takes its place at once.
 */
function Verb({ verb, rest, resting }: { verb: string; rest: ReactNode; resting: boolean }) {
  const still = useStill() || resting
  const [word, setWord] = useState(verb)
  const [turn, setTurn] = useState<Turn | null>(null)
  const box = useRef<HTMLSpanElement>(null)
  const next = useRef<HTMLSpanElement>(null)

  if (still) {
    // Held still, nothing turns: the line says the verb as it is, and goes on from it once things move again.
    if (word !== verb || turn) {
      setWord(verb)
      setTurn(null)
    }
    return (
      <>
        {verb}
        <span className="ml-1.5 min-w-0 truncate">{rest}</span>
      </>
    )
  }

  const pending = verb !== word

  // Each pass of the light ends with it off the word, so a waiting verb turns in as the next pass begins.
  const passed = (event: AnimationEvent<HTMLSpanElement>) => {
    if (event.animationName !== 'pulse-shine' || turn || !pending) return

    const fromWidth = box.current?.getBoundingClientRect().width
    const toWidth = next.current?.getBoundingClientRect().width
    if (fromWidth === undefined || toWidth === undefined) return

    setTurn({ from: word, fromWidth, toWidth })
    setWord(verb)
  }

  const turned = (event: AnimationEvent<HTMLSpanElement>) => {
    if (event.animationName === 'pulse-shine') setTurn(null)
  }

  // While it turns, the verb keeps the wider word's room, and the rest of the line glides by the difference.
  const words = turn ? <Swap from={turn.from} to={word} /> : word
  const room = turn ? ({ '--pulse-span': `${Math.max(turn.fromWidth, turn.toWidth)}px` } as CSSProperties) : undefined
  const glide = turn ? (turn.toWidth > turn.fromWidth ? 'pulse-glide-out' : 'pulse-glide-in') : undefined
  const shift = turn ? ({ '--pulse-shift': `${-Math.abs(turn.toWidth - turn.fromWidth)}px` } as CSSProperties) : undefined

  return (
    <>
      <span ref={box} className={cn('pulse-verb', turn && 'pulse-turn')} style={room} onAnimationIteration={passed} onAnimationEnd={turned}>
        {/* The word in the line's flow. While it turns, it only holds the place, and the gates draw both words. */}
        <span className={turn ? 'text-transparent' : undefined}>{word}</span>
        {turn ? words : null}
        <span key={turn ? 'turn' : 'rest'} aria-hidden="true" className="pulse-shine">
          <span>{words}</span>
        </span>
        {pending && !turn ? (
          <span ref={next} aria-hidden="true" className="pulse-next">
            {verb}
          </span>
        ) : null}
      </span>
      <span className={cn('ml-1.5 min-w-0 truncate', glide)} style={shift}>
        {rest}
      </span>
    </>
  )
}

/** The old word ahead of the light's middle and the new word behind it, each through its own gate (pulse.css). */
function Swap({ from, to }: { from: string; to: string }) {
  return (
    <>
      <span aria-hidden="true" className="pulse-gate pulse-gate-old">
        <span>{from}</span>
      </span>
      <span aria-hidden="true" className="pulse-gate pulse-gate-new">
        <span>{to}</span>
      </span>
    </>
  )
}
