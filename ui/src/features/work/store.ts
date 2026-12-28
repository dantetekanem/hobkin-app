import { create } from 'zustand'
import { sameWait, waitRecord } from '#shared/protocol/snapshot.ts'
import type { WorkState } from '#shared/protocol/work.ts'
import { hostStore, runCommand, useHasHost, useWork } from '@/lib/host/index.ts'
import { commandFor, executionKey, executionTargets, observeExecutionBoundary, receiptText, startupKey, startupTarget, startupReceiptText, type ExecutionControl, type ExecutionResult, type WorkAction } from './actions.ts'
import type { StartupTarget, StartupForceReceipt, StopExecutionArgs, StopExecutionReceipt } from '#shared/commands/registry.ts'
import { applySample } from './sample-actions.ts'
import { sampleWork } from './sample.ts'
import { hobkinAgentId } from '#shared/protocol/hobkins.ts'
import { draftAfterStop } from '../chat/outbox.ts'
import { drop as dropHobkinNotes } from '../hobkins/sent-notes.ts'
import { useAgentThreads } from './agent-threads.ts'
import { changeAgentDraft } from './use-agent-draft.ts'

/**
 * The Work screen's own state: the sample for a window with no host, what is under way, and the last thing Hobkin
 * said about each place on the screen. What work mode is lives in Hobkin. Spec: 011-work.
 */

/** Hobkin's answer to an action, for the place it was taken from. `lines` are a group's rows, one each. */
export interface Said {
  tone: 'done' | 'refused'
  text: string
  lines?: string[]
}

interface WorkUi {
  sample: WorkState
  /** Places with an action under way: a card's key, `group:merge`, a queue row's key, a project's slug, `mode`, an agent's id. */
  busy: Readonly<Record<string, true>>
  said: Readonly<Record<string, Said>>
  forget: (place: string) => void
  /** Puts what Hobkin said somewhere else, as a card that left hands its line to its section. */
  note: (place: string, said: Said) => void
}

export const useWorkUi = create<WorkUi>()((set, get) => ({
  sample: sampleWork(),
  busy: {},
  said: {},
  forget: (place) => {
    if (!(place in get().said)) return
    const { [place]: _gone, ...said } = get().said
    set({ said })
  },
  note: (place, said) => set({ said: { ...get().said, [place]: said } }),
}))

const activeRuns = new Map<string, symbol>()

const unsubscribeHost = hostStore.subscribe((state, previous) => {
  if (state.home === previous.home && state.epoch === previous.epoch && state.link === previous.link) {
    const target = state.owner?.startup?.target
    if (!state.owner?.startup || (target && startupKey(target) !== startupKey(previous.owner?.startup?.target ?? null))) {
      startupAttempt = null
      // Most messages have no startup in them: one that finds nothing to clear tells no reader.
      const { pending, receipt, text } = useStartup.getState()
      if (pending !== null || receipt !== null || text !== null) useStartup.setState({ pending: null, receipt: null, text: null })
    }
    const published = state.owner?.startup?.receipt
    if (
      published &&
      published !== previous.owner?.startup?.receipt &&
      state.link === 'open' &&
      published.target.home === state.home &&
      (!target || startupKey(target) === startupKey(published.target)) &&
      (!startupAttempt || published.attemptId === startupAttempt)
    ) useStartup.setState({ receipt: published, text: startupReceiptText(published) })
    return
  }

  const published = state.owner?.startup?.receipt
  const previousTarget = previous.owner?.startup?.target
  const target = state.owner?.startup?.target
  const fresh = published &&
    state.owner !== previous.owner &&
    ((published.attemptId === startupAttempt && useStartup.getState().pending !== null) ||
      JSON.stringify(published) !== JSON.stringify(previous.owner?.startup?.receipt))
  const matches = published &&
    (target
      ? startupKey(target) === startupKey(published.target)
      : previousTarget ? startupKey(previousTarget) === startupKey(published.target) : false)

  startupAttempt = null
  const receipt = published && state.link === 'open' && published.target.home === state.home && fresh && matches ? published : null
  useStartup.setState({ pending: null, receipt, text: receipt ? startupReceiptText(receipt) : null })

  observeExecutionBoundary(state, previous)
  executions.clear()
  latestExecution.clear()
  activeRuns.clear()
  useExecution.setState({ pending: {}, results: {} })
  const { busy, said } = useWorkUi.getState()
  if (Object.keys(busy).length || Object.keys(said).length) useWorkUi.setState({ busy: {}, said: {} })
})
import.meta.hot?.dispose(unsubscribeHost)

export const useStartup = create<{ pending: string | null; receipt: StartupForceReceipt | null; text: string | null }>()(() => ({ pending: null, receipt: null, text: null }))
let startupAttempt: string | null = null
export async function runStartupForce(target: StartupTarget) {
  const host = hostStore.getState()
  const key = startupKey(target)
  if (startupKey(startupTarget(host)) !== key) throw Error('Startup changed or disconnected. Nothing was forced.')
  if (useStartup.getState().pending === key) return

  const attemptId = startupAttempt = crypto.randomUUID()
  const current = () => {
    const now = hostStore.getState()
    return (
      startupAttempt === attemptId &&
      now.link === 'open' &&
      now.home === host.home &&
      now.epoch === host.epoch &&
      now.owner?.startup &&
      (!now.owner.startup.target || startupKey(startupTarget(now)) === key)
    )
  }
  useStartup.setState({ pending: key, receipt: null, text: null })

  try {
    const receipt = await runCommand('startup.force', { target, attemptId })
    if (startupKey(receipt.target) !== key || receipt.attemptId !== attemptId) throw Error('Startup receipt does not match this attempt.')
    if (current()) {
      const published = hostStore.getState().owner?.startup?.receipt
      const latest = published?.attemptId === attemptId ? published : receipt
      useStartup.setState({ receipt: latest, text: startupReceiptText(latest) })
    }
  } catch (error) {
    if (current()) useStartup.setState({ text: error instanceof Error ? error.message : String(error) })
  } finally {
    if (startupAttempt === attemptId) useStartup.setState({ pending: null })
  }
}

export const useExecution = create<{ pending: Record<string, true>; results: Record<string, ExecutionResult> }>()(() => ({ pending: {}, results: {} }))
let executionOrder = 0
const executions = new Map<string, symbol>()
const latestExecution = new Map<string, symbol>()
/** Each mode has independent custody. No accepted signal is treated as captured transport closure. */
export async function runExecution(target: ExecutionControl, mode: StopExecutionArgs['mode'], how?: StopExecutionArgs['how']): Promise<StopExecutionReceipt | undefined> {
  const host = hostStore.getState()
  const key = executionKey(target, mode)
  const currentSource = () => {
    const now = hostStore.getState()
    return (
      now.link === 'open' &&
      now.owner?.state === 'live' &&
      now.home === target.home &&
      now.epoch === host.epoch &&
      now.snapshot.stopControls?.home === target.home &&
      now.snapshot.stopControls.epoch === target.epoch
    )
  }
  const live = () =>
    currentSource() &&
    executionTargets(hostStore.getState()).some(
      now =>
        executionKey(now) === executionKey(target) &&
        (mode === 'force' ? now.canForce : now.canStop),
    )

  if (!live()) throw Error('This execution changed or disconnected. Nothing was stopped.')
  if (useExecution.getState().pending[key]) return

  const token = Symbol(key)
  const order = ++executionOrder
  executions.set(key, token)
  latestExecution.set(executionKey(target), token)
  useExecution.setState(state => ({ pending: { ...state.pending, [key]: true } }))

  const args: StopExecutionArgs = {
    target: {
      home: target.home,
      epoch: target.epoch,
      kind: target.kind,
      runId: target.runId,
      ...(target.agentId ? { agentId: target.agentId } : {}),
      ...(target.generation ? { generation: target.generation } : {}),
    },
    mode,
    attemptId: crypto.randomUUID(),
    ...(how &&
    target.kind === 'run' &&
    host.snapshot.runs?.some(run => run.id === target.runId && run.work)
      ? { how }
      : {}),
  }

  try {
    const receipt = await runCommand('execution.stop', args)
    if (
      executionKey(receipt.target, receipt.mode) !== key ||
      receipt.attemptId !== args.attemptId
    ) {
      throw Error('Stop receipt does not match this attempt.')
    }
    if (executions.get(key) !== token || !currentSource()) return

    // The turn can disappear before Stop answers. Route by the original snapshot, never the selected pane.
    const recovery = receipt.queueRecovery
    if (target.kind === 'run' && recovery.status === 'confirmed' && !recovery.alreadyReturned && recovery.unsent.length) {
      const durable = host.snapshot.hobkins?.find(row => row.run === target.runId)
      const agent = durable ? hobkinAgentId(durable.id) : target.runId
      changeAgentDraft(agent, draft => draftAfterStop(recovery.unsent, draft))
      if (durable) dropHobkinNotes(durable.id, recovery.noteIds ?? [])
      else useAgentThreads.getState().drop(agent, recovery.noteIds ?? [])
    }

    if (latestExecution.get(executionKey(target)) === token) {
      useExecution.setState(state => ({
        results: {
          ...state.results,
          [executionKey(target)]: {
            target,
            order,
            text: receiptText(receipt),
            receipt,
          },
        },
      }))
    }
    return receipt
  } catch (error) {
    if (
      executions.get(key) === token &&
      latestExecution.get(executionKey(target)) === token &&
      currentSource()
    ) {
      useExecution.setState(state => ({
        results: {
          ...state.results,
          [executionKey(target)]: {
            target,
            order,
            text: error instanceof Error ? error.message : String(error),
          },
        },
      }))
    }
    throw error
  } finally {
    if (executions.get(key) === token) {
      executions.delete(key)
      const { [key]: _done, ...pending } = useExecution.getState().pending
      useExecution.setState({ pending })
    }
  }
}

/** Work mode to draw: the host's once a host has answered, the sample before that. Null while a host has not said. */
export function useWorkView(): { work: WorkState | null; live: boolean } {
  const live = useHasHost()
  const hosted = useWork()
  const sample = useWorkUi((state) => state.sample)
  return { work: live ? hosted : sample, live }
}

// A card's yes on the sample takes a moment, as it does in Hobkin, so what is under way can be seen.
const SAMPLE_PAUSE_MS = 420
const runsAWhile = (action: WorkAction) => action.do === 'change' || action.do === 'group'

/**
 * Carries an action out: as the host's command, which is Hobkin's own work action, or on the sample without a host.
 * What Hobkin says comes back to `place`, the part of the screen it was taken from: a refusal in Hobkin's words,
 * or what was done.
 */
export async function runWork(action: WorkAction, { live, place }: { live: boolean; place: string }): Promise<Said> {
  if (action.do === 'stop') place = `stop:${action.run}`
  const { busy, forget } = useWorkUi.getState()
  if (busy[place]) return { tone: 'refused', text: 'This is already under way.' }

  forget(place)
  const run = Symbol(place)
  activeRuns.set(place, run)
  useWorkUi.setState({ busy: { ...busy, [place]: true } })

  let said: Said
  try {
    said = live ? await onHost(action) : await onSample(action)
  } catch (error) {
    said = { tone: 'refused', text: error instanceof Error ? error.message : String(error) }
  }

  if (activeRuns.get(place) === run) {
    activeRuns.delete(place)
    const { [place]: _done, ...stillBusy } = useWorkUi.getState().busy
    useWorkUi.setState({ busy: stillBusy })
    if (said.text || said.lines?.length) useWorkUi.getState().note(place, said)
  }
  return said
}

/** The host's command for the action. A refusal rejects, with Hobkin's words. */
async function onHost(action: WorkAction): Promise<Said> {
  if (action.do === 'stop') {
    const host = hostStore.getState()
    const current = waitRecord(host.snapshot.runs?.find(run => run.id === action.run))
    if (action.wait) {
      if (host.link !== 'open' || host.owner?.state !== 'live' || !sameWait(current, action.wait) || action.how !== 'for-now') {
        throw Error('This wait changed or ended. Nothing was cancelled.')
      }
      const answer = await runCommand('agent.stop', { run: action.run, how: 'for-now', wait: action.wait })
      return { tone: 'done', text: answer.message }
    }
    const target = executionTargets(host).find(row => row.kind === 'run' && row.runId === action.run)
    if (current || !target || (action.control !== undefined && action.control !== executionKey(target))) throw Error('No live control for this run. Nothing was stopped.')
    const receipt = await runExecution(target, 'stop', action.how)
    return { tone: receipt?.stop.status === 'confirmed' && receipt.closure.status === 'confirmed' ? 'done' : 'refused', text: receipt ? receiptText(receipt) : 'Execution result unknown.' }
  }
  const call = commandFor(action)
  // The call's name and arguments travel together, so the pair is always one the registry knows.
  const run = runCommand as (name: string, args: unknown) => Promise<{ message?: string; lines?: string[] } | null>
  const answer = await run(call.name, call.args)

  return {
    tone: 'done',
    text: answer?.message ?? '',
    ...(answer?.lines ? { lines: answer.lines } : {}),
  }
}

async function onSample(action: WorkAction): Promise<Said> {
  if (runsAWhile(action)) await new Promise((resolve) => setTimeout(resolve, SAMPLE_PAUSE_MS))

  const outcome = applySample(useWorkUi.getState().sample, action)
  if ('refused' in outcome) return { tone: 'refused', text: outcome.refused }

  useWorkUi.setState({ sample: outcome.state })
  return {
    tone: 'done',
    text: outcome.message,
    ...(outcome.lines ? { lines: outcome.lines } : {}),
  }
}
