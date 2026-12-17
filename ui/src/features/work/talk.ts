import type { CommandArgs, CommandResults, TakenBack, StopExecutionArgs } from '#shared/commands/registry.ts'
import type { PoolTarget } from '#shared/protocol/pool.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import type { HostState } from '../../lib/host/state.ts'
import { draftAfterStop } from '../chat/outbox.ts'
import { executionTargets, executionKey, type ExecutionControl } from './actions.ts'

/**
 * Talking to an agent from its page, one way for every agent: a run hobkin started and a durable hobkin the user started
 * and drives. Each agent's own commands are behind it (`agentTalk`), its turn in flight stops the same way (`talkTurn`),
 * and the keys are the main chat's (`composer-keys.ts`). The page's controls are `useTalkControls`. Pure, so the rules
 * are tested without a window.
 */

/** The agent a talk box speaks to. */
export type TalkAgent = { kind: 'run'; run: string } | { kind: 'hobkin'; id: string; expectedWorker?: PoolTarget }

/** How a message waits for the agent's turn in flight, as Pi's keys queue it: Enter steers, Alt+Enter follows up, Control+Enter interrupts. */
export type TalkQueue = 'steer' | 'follow-up' | 'interrupt'

/** What Continue sends after the user stopped a durable hobkin's turn. Pi cannot resume a stopped run, so the user's word goes. */
export const CONTINUE_WORDS = 'Continue'

export interface TalkMessage {
  text: string
  noteId?: string
  /** The handles of the images attached for this agent. */
  images?: readonly string[]
  /** Screen dictation capture IDs attached for this agent. */
  screenCaptures?: readonly string[]
  /** When the user pressed Enter, for the timing of a turn the words start. */
  sentAt?: number
  queue?: TalkQueue
}

export interface TalkSaid {
  /** The words wait for the turn in flight. */
  queued: boolean
  /** The words started the agent's next turn: a durable hobkin's that waited. */
  started: boolean
  /** The run the words reached or started. */
  run: string
  /** What a turn the words interrupted never read, as the user typed it. */
  unsent: readonly TakenBack[]
}

/** What a talk box does to its agent through the host. Stop and force are its turn's (`talkTurn`), the same for every agent. */
export interface AgentTalk {
  /** While the agent works the words reach its turn as `queue` says; a durable hobkin that waits takes them as its next turn. */
  say(message: TalkMessage): Promise<TalkSaid>
  /** Pi's Alt+Up: what waits for the turn in flight comes back, and the turn goes on. */
  takeBack(): Promise<readonly TakenBack[]>
}

/** How the host is asked: `runCommand`, or a fake in a test. */
export type TalkRun = <Name extends 'agent.say' | 'agent.dequeue' | 'hobkin.say' | 'hobkin.dequeue'>(name: Name, args: CommandArgs<Name>) => Promise<CommandResults[Name]>

export function agentTalk(agent: TalkAgent, run: TalkRun): AgentTalk {
  const words = ({ text, noteId, images, screenCaptures, queue }: TalkMessage) => ({
    ...(text ? { text } : {}),
    ...(noteId ? { noteId } : {}),
    ...(images?.length ? { images: [...images] } : {}),
    ...(screenCaptures?.length ? { screenCaptures: [...screenCaptures] } : {}),
    ...(queue ? { queue } : {}),
  })

  if (agent.kind === 'run') {
    return {
      say: async (message) => {
        const { screenCaptures: _ignored, ...base } = words(message)
        const said = await run('agent.say', { run: agent.run, ...base })
        return { queued: said.queued, started: false, run: agent.run, unsent: said.unsent ?? [] }
      },
      takeBack: async () => (await run('agent.dequeue', { run: agent.run })).unsent,
    }
  }
  return {
    say: async (message) => {
      const sentAt = message.sentAt === undefined ? {} : { sentAt: message.sentAt }
      const { screenCaptures, ...base } = words(message)
      const said = await run('hobkin.say', {
        id: agent.id,
        ...base,
        ...(screenCaptures ? { screenCaptures } : {}),
        ...sentAt,
        ...(agent.expectedWorker ? { expectedWorker: agent.expectedWorker } : {}),
      })
      return { queued: said.queued, started: said.started, run: said.run, unsent: said.unsent ?? [] }
    },
    takeBack: async () => (await run('hobkin.dequeue', { id: agent.id })).unsent,
  }
}

/** The selected conversation, including main. A durable's worker pairing belongs to that selection. */
export type CurrentTurnAgent = TalkAgent | { kind: 'main' }
export type CurrentTurnState = Pick<HostState, 'link' | 'home' | 'owner' | 'snapshot' | 'epoch'>

const sameWorker = (left: PoolTarget | undefined, right: PoolTarget | undefined) =>
  left === undefined ? right === undefined : right !== undefined && left.name === right.name && left.workerId === right.workerId && left.pairedAt === right.pairedAt && left.pairingId === right.pairingId

/** Independent native Stop and Force capabilities, scoped to the selected conversation's exact current turn. */
export function currentTurnTarget(state: CurrentTurnState, agent: CurrentTurnAgent, mode: StopExecutionArgs['mode']): ExecutionControl | undefined {
  const kind = agent.kind === 'main' ? 'main' : 'run'
  let run = agent.kind === 'run' ? agent.run : undefined
  if (agent.kind === 'hobkin') {
    const matches = state.snapshot.hobkins?.filter(row => row.id === agent.id) ?? []
    const hobkin = matches.length === 1 ? matches[0] : undefined
    if (!hobkin || hobkin.state !== 'working' || !sameWorker(agent.expectedWorker, hobkin.machine ?? hobkin.subagentMachine)) return undefined
    run = hobkin.run ?? undefined
  }
  if (kind === 'run' && !run) return undefined
  const candidates = executionTargets(state).filter(target => target.kind === kind && target.agentId === undefined && (kind === 'main' || target.runId === run))
  const target = candidates.length === 1 ? candidates[0] : undefined
  return target?.generation && (mode === 'force' ? target.canForce : target.canStop) ? target : undefined
}

/** Recheck a previously captured current-turn choice after confirmation, before calling runExecution. */
export function currentTurnStillMatches(state: CurrentTurnState, agent: CurrentTurnAgent, held: ExecutionControl, mode: StopExecutionArgs['mode']): boolean {
  const current = currentTurnTarget(state, agent, mode)
  return current !== undefined && executionKey(current, mode) === executionKey(held, mode)
}

export function talkTurn(state: CurrentTurnState, agent: TalkAgent): ExecutionControl | undefined {
  return currentTurnTarget(state, agent, 'stop')
}

/** What End ends on an agent's page: a durable hobkin, or a run, which End force stops. */
export type EndTarget = { kind: 'hobkin'; id: string } | { kind: 'run'; control: ExecutionControl }

/**
 * What End and Control+X end for an agent, by the id the window names it with: a durable hobkin the host has, never
 * only its turn, or a run while the host can force stop it. Null when there is nothing to end, as once a run has finished.
 */
export function endTarget(state: Pick<HostState, 'link' | 'home' | 'owner' | 'snapshot' | 'epoch'>, agentId: string): EndTarget | null {
  const hobkin = hobkinOfAgent(agentId)
  if (hobkin !== null) return state.snapshot.hobkins?.some((summary) => summary.id === hobkin) ? { kind: 'hobkin', id: hobkin } : null
  const control = executionTargets(state).find((target) => target.kind === 'run' && target.runId === agentId && target.canForce)
  return control ? { kind: 'run', control } : null
}

/** The agent's last turn is one the user stopped and nothing has started since, so it can go on. A run ends when it is stopped. */
export function stoppedTurn(state: Pick<HostState, 'snapshot'>, agent: TalkAgent): boolean {
  if (agent.kind === 'run') return false
  const hobkin = state.snapshot.hobkins?.find((summary) => summary.id === agent.id)
  return hobkin?.state === 'waiting' && hobkin.last?.status === 'interrupted'
}

/** A message the page sent that may still wait for the turn: how it waits, and whether the turn has read it yet. */
export interface WaitingNote {
  id: string
  text: string
  queue?: 'steer' | 'follow-up'
  waiting: boolean
}

/** A quiet row above the box for a message that waits for the turn, with how it waits. */
export interface QueuedRow {
  key: string
  queue: 'steer' | 'follow-up'
  text: string
}

/** The rows for what waits for the turn, in the order it was sent. */
export function waitingRows(notes: readonly WaitingNote[]): QueuedRow[] {
  return notes.flatMap((note) => (note.waiting && note.queue ? [{ key: note.id, queue: note.queue, text: note.text }] : []))
}

/** The box once what was given back is in it, ahead of what is being typed. */
export const draftWithTakenBack = (draft: string, unsent: readonly TakenBack[]): string => draftAfterStop(unsent.map(({ text }) => text), draft)

/** The page's notes that came back into the box, by their ids: they leave the page. */
export const takenNoteIds = (unsent: readonly TakenBack[]): string[] => unsent.flatMap(({ noteId }) => (noteId ? [noteId] : []))
