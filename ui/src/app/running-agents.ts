import { useMemo } from 'react'
import { create } from 'zustand'
import { useActionItems } from '@/features/actions/store.ts'
import { requestCanvasFocus } from './focus.ts'
import { remembered } from './location.ts'
import type { Choice } from '@/features/questions/queue.ts'
import { useQuestions } from '@/features/questions/store.ts'
import { useSettings } from '@/features/settings/store.ts'
import { activeSubagentCount } from '@/features/teams/activity.ts'
import { useAgentThreads } from '@/features/work/agent-threads.ts'
import { createAgentControls, executionTargets, receiptText, type AgentControlState } from '@/features/work/actions.ts'
import { runExecution } from '@/features/work/store.ts'
import { listedAgent, listedAgents, wordsOf, type ListedAgent } from '@/features/hobkins/list.ts'
import { hobkinOfAgent } from '#shared/protocol/hobkins.ts'
import { sameWait, type WireSnapshot } from '#shared/protocol/snapshot.ts'
import { childrenAreLive, hasHost, keepEachEqual, sameAgentsQuietly, sameFields } from '@/lib/host/frame.ts'
import { hostStore, runCommand, useHasHost, useHostEqual, useListHost, useListHostKept, type HostState } from '@/lib/host/index.ts'
import { agentQuestionId, answeredAgents, nextAsking, waitingFirst } from './asking.ts'
import { useView } from './view-store.ts'

/**
 * The agents working right now, for the frame. With a host connected they are hobkin's own: every run that is
 * not the main conversation (agents it started, routines running), with what each is doing and its mood from
 * its activity. With no host they are sample values: as many as the "Agents at once" setting allows, two of
 * them waiting for the user, to show what that looks like.
 */
export interface RunningAgent extends ListedAgent {
  /** What the agent is waiting on the user for, in its own words. Absent while it gets on with its work. */
  asks?: string
  /** The answers it offers, shown in the question sheet. The user can always type another. */
  choices?: Choice[]
  /** The choice the agent recommends, and why. */
  recommended?: string
  why?: string
}

const POOL: RunningAgent[] = [
  { id: 'a1', title: 'Fix the login redirect loop', project: 'storefront', doing: 'running the auth tests', tier: 'high', hue: 262, mood: 'working', kind: 'work', onClaudeCode: true },
  {
    id: 'a2',
    title: 'Look for dependency updates',
    project: 'billing-api',
    doing: 'reading the changelog',
    tier: 'fast',
    hue: 200,
    mood: 'searching',
    kind: 'work',
    asks: 'One update changes how invoices round. Take it now, or hold it for a review?',
    choices: [
      { value: 'take', label: 'Take it now' },
      { value: 'hold', label: 'Hold it for a review' },
    ],
    recommended: 'hold',
    why: 'Rounding changes what customers are charged, so a person should see it before it ships.',
  },
  { id: 'a3', title: 'Morning recap', project: 'routine', doing: 'writing the report', tier: 'mid', hue: 86, mood: 'thinking', kind: 'routine' },
  { id: 'a4', title: 'Tighten the checkout tests', project: 'storefront', doing: 'reading the test file', tier: 'mid', hue: 20, mood: 'working', kind: 'work' },
  {
    id: 'a5',
    title: 'Review the invoice export',
    project: 'billing-api',
    doing: 'grading the diff',
    tier: 'high',
    hue: 320,
    mood: 'focused',
    kind: 'work',
    asks: 'The export has no test for refunds. Should I add one before I grade it?',
    choices: [
      { value: 'add', label: 'Add the refund test first' },
      { value: 'grade', label: 'Grade it as it is' },
    ],
    recommended: 'add',
    why: 'Refunds are where exports like this usually break.',
  },
  { id: 'a6', title: 'Refresh the install guide', project: 'docs-site', doing: 'checking the commands', tier: 'fast', hue: 150, mood: 'working', kind: 'work' },
  { id: 'a7', title: 'Watch the last release', project: 'storefront', doing: 'reading the error log', tier: 'fast', hue: 40, mood: 'searching', kind: 'work' },
  { id: 'a8', title: 'Plan the rate limiter', project: 'billing-api', doing: 'tracing the request path', tier: 'max', hue: 290, mood: 'thinking', kind: 'work', onClaudeCode: true },
]

/** The questions answered in this window. Sample state: the host will say which agents are waiting. */
const useAnswered = create<{ ids: readonly string[] }>()(() => ({ ids: [] }))

/** An agent that has had its answer gets on with its work. */
function settle(agent: RunningAgent, answered: readonly string[]): RunningAgent {
  if (!agent.asks || !answered.includes(agent.id)) return agent
  const { asks: _answered, ...working } = agent
  return working
}

function running(limit: number, answered: readonly string[]): RunningAgent[] {
  // An agent that waits for the user comes first, so it is never below the fold of a long list.
  return waitingFirst(POOL.slice(0, limit).map((agent) => settle(agent, answered)))
}

/**
 * hobkin's agents with a host: the user's durable hobkins, then every run at work that is not the main conversation,
 * taken from the host at most five times a second (`listStore`). The open agent's page follows every frame (`useAgent`).
 * Each agent keeps its identity while it says the same, and the list while every agent does, so a row draws again
 * only for its own agent. `withUpdate` says whether the reader draws an agent's latest words: one that does not is
 * left alone while only those change, which is most of the time while agents stream.
 */
function useHostedAgents(withUpdate: boolean): RunningAgent[] {
  const same = withUpdate ? sameFields : sameAgentsQuietly
  return useListHostKept((state) => listedAgents(state.snapshot), (held, next) => keepEachEqual(held, next, same) as RunningAgent[])
}

/** The agents at work. Pass `withUpdate` only to draw what each said last: the others do not draw again as it changes. */
export function useRunningAgents({ withUpdate = false }: { withUpdate?: boolean } = {}): RunningAgent[] {
  const live = useHasHost()
  const hosted = useHostedAgents(withUpdate)
  const limit = useSettings((state) => state.agents)
  const answered = useAnswered((state) => state.ids)
  return useMemo(() => (live ? hosted : running(limit, answered)), [live, hosted, limit, answered])
}

/** One agent, following whether it is still waiting. It is found even after it has left the list. */
export function useAgent(id: string | null): RunningAgent | undefined {
  const live = useHasHost()
  // Only this agent: another agent's steps do not draw its screen again.
  const hosted = useHostEqual((state) => listedAgent(state.snapshot, id), sameFields)
  const answered = useAnswered((state) => state.ids)
  return useMemo(() => {
    if (live) return hosted
    const agent = POOL.find((entry) => entry.id === id)
    return agent && settle(agent, answered)
  }, [id, live, hosted, answered])
}

/**
 * What one agent of the list said last, in one line, for its row: read from that agent alone (`wordsOf`), so a row
 * costs a lookup, not the whole list. It takes new words with the list, at most five times a second. Without a host,
 * the sample agent's own words.
 */
export function useAgentWords(agent: Pick<RunningAgent, 'id' | 'update'>): string | undefined {
  const live = useHasHost()
  const said = useListHost((state) => (live ? wordsOf(state.snapshot, agent.id) : undefined))
  return live ? said : agent.update
}

/**
 * How a list counts the agents that come and go: the ones at work, apart from them the living jobs idle between their
 * turns (spec 072) and the ones that wait for their time with no process (spec 053), and the ones that need the user.
 */
export function agentCounts(agents: readonly RunningAgent[]): { working: number; waiting: number; idle: number; needYou: number } {
  const waiting = agents.filter((agent) => agent.waits !== undefined).length
  const idle = agents.filter((agent) => agent.idle !== undefined).length
  const needYou = agents.filter((agent) => agent.asks).length
  return { working: agents.length - waiting - idle, waiting, idle, needYou }
}

/** The count over the agents that come and go: how many work, then how many are idle and how many wait for their time, each only when some do. */
export function othersCount({ working, waiting, idle = 0 }: { working: number; waiting: number; idle?: number }): string {
  const parts = [`${working} working`, idle ? `${idle} idle` : null, waiting ? `${waiting} waiting` : null]
  return parts.filter(Boolean).join(' · ')
}

/** An agent of a list whose face holds still: a durable hobkin between its turns, a living job idle between its own, or a run that waits for its time. */
export const atRest = (agent: Pick<RunningAgent, 'durable' | 'waits' | 'idle'>): boolean => agent.durable?.state === 'waiting' || agent.waits !== undefined || agent.idle !== undefined

/** The minimum number of listed agents before showing the count badge near the pet (matching the 4 visible dock rows). */
export const RUNNING_BADGE_MIN = 4

/** How many listed hobkins and agents are actively working right now, excluding waiting and idle ones. */
export function activeAgentCount(agents: readonly Pick<RunningAgent, 'durable' | 'waits' | 'idle'>[]): number {
  return agents.reduce((count, agent) => count + (atRest(agent) ? 0 : 1), 0)
}

/** The count shown near the pet once at least four agents are listed in the dock, or null below that. */
export function petRunningBadge(agents: readonly Pick<RunningAgent, 'durable' | 'waits' | 'idle'>[]): number | null {
  return agents.length >= RUNNING_BADGE_MIN ? agents.length : null
}

/** How many hobkins and agents are listed in the dock right now; re-renders only when the count itself changes. */
export function useListedAgentCount(): number {
  const live = useHasHost()
  const hosted = useListHost((state) => (live ? listedAgents(state.snapshot).length : 0))
  const limit = useSettings((state) => state.agents)
  return live ? hosted : Math.min(POOL.length, limit)
}

/** Read the existing list feed once per roster change, not per streamed word or mounted agent. */
export function useActiveSubagentCount(): number {
  const select = useMemo(() => {
    let previous: WireSnapshot = {}
    let count = 0
    return (state: HostState) => {
      if (!hasHost(state) || !childrenAreLive(state.snapshot, state)) return 0
      const { teamsAgents, mainChildren, jobChildren } = state.snapshot
      if (teamsAgents !== previous.teamsAgents || mainChildren !== previous.mainChildren || jobChildren !== previous.jobChildren) {
        previous = { teamsAgents, mainChildren, jobChildren }
        count = activeSubagentCount(previous)
      }
      return count
    }
  }, [])
  return useListHost(select)
}

/** How many hobkins and agents are actively working right now; re-renders only when the count itself changes. */
export function useActiveAgentCount(): number {
  const live = useHasHost()
  const hosted = useListHost((state) => (live ? activeAgentCount(listedAgents(state.snapshot)) : 0))
  const limit = useSettings((state) => state.agents)
  return live ? hosted : Math.min(POOL.length, limit)
}

/** The line under a waiting or idle run's name: until when or since when, then its words, or its project when it has none. */
export const waitingRowWords = (agent: Pick<RunningAgent, 'doing' | 'project'>, words: string | undefined): string => `${agent.doing} · ${words ?? agent.project}`

/** The running agents as they are this instant, for code outside a component. */
export function runningAgents(): RunningAgent[] {
  const host = hostStore.getState()
  if (hasHost(host)) return listedAgents(host.snapshot)
  return running(useSettings.getState().agents, useAnswered.getState().ids)
}

export const useAgentControl = create<AgentControlState>()(() => ({ target: null, busy: false, result: null }))
export const agentControls = createAgentControls({
  selected: () => {
    const view = useView.getState()
    const host = hostStore.getState()
    // A durable hobkin is stopped through the run of its turn in flight. Stop never ends the hobkin.
    const runId = view.screen === 'agent' ? (turnInFlight(host.snapshot, view.openAgent) ?? view.openAgent) : null
    const control =
      view.screen === 'agent'
        ? executionTargets(host).find(target => target.kind === 'run' && target.runId === runId)
        : undefined
    const agent = view.screen === 'agent' ? findAgent(view.openAgent) : undefined

    if (control && !agent?.waits) {
      return {
        id: control.runId,
        title: control.label,
        project: control.rootId,
        kind: control.kind,
        source: JSON.stringify([host.home, host.epoch, control.epoch]),
      }
    }

    // A run that waits holds no process, so hobkin lists no live control for it: the host stops it from its record.
    if ((!hasHost(host) || agent?.waits !== undefined) && agent) {
      return { ...agent, source: `${host.home}:${host.epoch}` }
    }

    return undefined
  },
  send: async (id, mode = 'stop', wait) => {
    if (wait) {
      if (!sameWait(findAgent(id)?.waitRecord, wait)) throw Error('This wait changed or ended. Nothing was cancelled.')
      return (await runCommand('agent.stop', { run: id, how: 'for-now', wait })).message
    }
    const target = executionTargets(hostStore.getState()).find(target => target.kind === 'run' && target.runId === id)
    if (target) {
      const receipt = await runExecution(target, mode, 'for-now')
      return receipt ? receiptText(receipt) : 'Current execution result unknown.'
    }
    throw new Error('No live control for this run. Nothing was stopped.')
  },
  changed: (state) => useAgentControl.setState(state),
})
const unsubscribeControls = hostStore.subscribe((state, previous) => {
  if (state.home !== previous.home || state.epoch !== previous.epoch || state.link !== previous.link) agentControls.reset()
})
import.meta.hot?.dispose(unsubscribeControls)

/** What the agent asked, also after the user has answered it, so the canvas can keep the exchange. */
export function questionOf(id: string | null): string | undefined {
  // Sample agents only. A real agent's question reaches the user through hobkin's own questions (the question sheet).
  if (hasHost(hostStore.getState())) return undefined
  return POOL.find((entry) => entry.id === id)?.asks
}

/** What some sample agents have done so far, in hobkin's activity shape, by agent id. A real agent's comes from the host (`useAgentActivity`). */
export { SAMPLE_ACTIVITY } from '@/features/agent-activity/sample.ts'

/** The run of a durable hobkin's turn in flight, for its agent id. Null for any other agent, and while it waits. */
function turnInFlight(snapshot: WireSnapshot, agentId: string | null): string | null {
  const id = hobkinOfAgent(agentId)
  return id ? (snapshot.hobkins?.find((hobkin) => hobkin.id === id)?.run ?? null) : null
}

export function findAgent(id: string | null): RunningAgent | undefined {
  const host = hostStore.getState()
  if (hasHost(host)) return listedAgent(host.snapshot, id)
  const agent = POOL.find((entry) => entry.id === id)
  return agent && settle(agent, useAnswered.getState().ids)
}

/** The user answered this agent. */
export function answerAgent(id: string): void {
  const { ids } = useAnswered.getState()
  if (!ids.includes(id)) useAnswered.setState({ ids: [...ids, id] })
}

/**
 * Puts an agent's question in the question sheet, the same one Action Items uses: its choices, the one it
 * recommends, and room to type another answer. False when the agent is not waiting.
 */
export function askAgent(id: string): boolean {
  const agent = findAgent(id)
  if (!agent?.asks) return false
  useView.getState().closeVeil()
  useQuestions.getState().raise({
    id: agentQuestionId(agent.id),
    from: agent.title,
    question: agent.asks,
    choices: agent.choices ?? [],
    recommended: agent.recommended,
    why: agent.why,
  })
  return true
}

/** Hosted agents ask through the question sheet, not through the sample agents' `asks` field. */
export function nextAgentQuestion() {
  const host = hostStore.getState()
  if (hasHost(host)) {
    const id = host.question?.id
    if (id && useQuestions.getState().queue.waiting[0]?.id === id) return { kind: 'sheet', id } as const
    // After “later”, the filed decision owns the answer; never raise a local copy of it.
    const { rows, answering } = useActionItems.getState()
    const row = rows.find(row => ['outside', 'work', 'routine', 'chat'].includes(row.item?.answerTo?.kind ?? '') && !answering.includes(row.id))
    return row ? { kind: 'action', id: row.id } as const : null
  }
  const view = useView.getState()
  const id = nextAsking(runningAgents(), view.screen === 'agent' ? view.openAgent : null)
  return id ? { kind: 'sample', id } as const : null
}

export function answerNext(): boolean {
  const next = nextAgentQuestion()
  if (!next) return false
  if (next.kind === 'sample' && !askAgent(next.id)) return false
  const view = useView.getState()
  view.closeVeil()
  if (next.kind === 'action') {
    view.openScreen('actions')
    remembered.setState({ action: next.id })
    view.engageCanvas()
    requestCanvasFocus()
  } else {
    useQuestions.setState({ opened: next.kind === 'sheet' ? next.id : agentQuestionId(next.id) })
  }
  return true
}

// An answer given in the sheet, here or from Action Items, reaches the agent that asked: it stops waiting,
// and its exchange keeps the answer in words.
useQuestions.subscribe((state, previous) => {
  if (state.queue.answered === previous.queue.answered) return
  const labelOf = (agentId: string, value: string) => POOL.find((agent) => agent.id === agentId)?.choices?.find((choice) => choice.value === value)?.label
  for (const { agentId, text } of answeredAgents(previous.queue.answered, state.queue.answered, labelOf)) {
    answerAgent(agentId)
    useAgentThreads.getState().say(agentId, text)
  }
})
