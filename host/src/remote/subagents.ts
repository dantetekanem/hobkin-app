import { createHash } from 'node:crypto'
import { MAIN_ACTIVITY, type ActivityEntry } from '#shared/protocol/activity.ts'
import type { RunChild } from '#shared/protocol/snapshot.ts'
import type { TeamsAgent } from '#shared/protocol/teams.ts'
import type { RemoteAgentState } from './principal.ts'

/** What of hobkin's snapshot says who started whom. */
export interface SubagentSource {
  readonly teamsAgents?: Readonly<Record<string, readonly Partial<TeamsAgent>[]>>
  readonly mainChildren?: readonly RunChild[]
  readonly jobChildren?: Readonly<Record<string, readonly RunChild[]>>
}

/** A sub-agent as the phone may know it: a pi-extended-teams, Claude Code or Antigravity one, or one of hobkin's own helpers. */
export interface Subagent {
  readonly id: string
  readonly name?: string
  readonly state: RemoteAgentState
  readonly source?: TeamsAgent['from']
  /** What it was asked. */
  readonly task?: string
  /** What it last said it is doing. */
  readonly progress?: string
  /** Its phase, or the tool it uses now. */
  readonly phase?: string
  /** What it reported. */
  readonly summary?: string
  readonly steps?: readonly ActivityEntry[]
  readonly startedAt?: number
}

/** It runs or waits for its turn. */
export const isOut = ({ state }: { state: RemoteAgentState }): boolean => state === 'running' || state === 'queued'

const HELPER_STATE: Record<RunChild['state'], RemoteAgentState> = {
  queued: 'queued', running: 'running', cancelling: 'running', reported: 'done', completed: 'done', failed: 'failed', cancelled: 'interrupted', stopped: 'unknown', unknown: 'unknown',
}

const TURN = /^hobkin:([0-9a-f]{8}):\d+$/
/** Whose turn a run is, when it is one of a durable hobkin's. */
export const hobkinOfTurn = (run: string): string | undefined => TURN.exec(run)?.[1]

const OWNER_MOST = 47
/**
 * Short, and made only of what an id on the phone may hold. The id of the call that started a sub-agent can be longer
 * than that and has a `|` in it on OpenAI's models, so it never goes into the id as it is.
 */
const idOf = (owner: string, run: string, key: string) =>
  `${owner.slice(0, OWNER_MOST)}:${createHash('sha256').update(`${run}\n${key}`).digest('hex').slice(0, 16)}`

/** Who works for whom in one snapshot. */
export class Subagents {
  readonly #from: SubagentSource
  /** The runs that started any, by the durable hobkin whose turns they are. */
  readonly #turns = new Map<string, string[]>()

  constructor(from: SubagentSource) {
    this.#from = from
    for (const run of new Set([...Object.keys(from.teamsAgents ?? {}), ...Object.keys(from.jobChildren ?? {})])) {
      const hobkin = hobkinOfTurn(run)
      if (hobkin) this.#turns.set(hobkin, [...(this.#turns.get(hobkin) ?? []), run])
    }
  }

  /** All that the turn an agent is in started, and of its earlier turns those still at work: they can outlive their turn. The ones at work come first. */
  of(owner: string, run?: string | null): Subagent[] {
    const all = [...(run ? this.#startedBy(owner, run) : []), ...this.#earlier(owner, run).filter(isOut)]
    return [...all.filter(isOut), ...all.filter((one) => !isOut(one))]
  }

  /** One by its id, also after it ended. */
  find(owner: string, run: string | null | undefined, id: string): Subagent | undefined {
    if (!id.startsWith(`${owner.slice(0, OWNER_MOST)}:`)) return undefined
    return [...(run ? this.#startedBy(owner, run) : []), ...this.#earlier(owner, run)].find((one) => one.id === id)
  }

  #earlier(owner: string, run?: string | null): Subagent[] {
    // Pi can name the same dispatch again in a later turn.
    const known = new Set((run ? this.#from.teamsAgents?.[run] : undefined)?.flatMap(({ lifecycle }) => lifecycle ?? []))
    return (this.#turns.get(owner) ?? []).filter((other) => other !== run).flatMap((other) => this.#startedBy(owner, other, known))
  }

  #startedBy(owner: string, run: string, known?: Set<string>): Subagent[] {
    const teams = (this.#from.teamsAgents?.[run] ?? []).flatMap(({ key, name, lifecycle, state = 'unknown', from, task, progress, phase, summary, steps, startedAt }): Subagent[] => {
      if (lifecycle && known?.has(lifecycle)) return []
      if (lifecycle) known?.add(lifecycle)
      return [{ id: idOf(owner, run, key ?? name ?? ''), name, state, source: from, task, progress, phase, summary, steps, startedAt }]
    })
    const children = (run === MAIN_ACTIVITY ? this.#from.mainChildren : this.#from.jobChildren?.[run]) ?? []
    return [
      ...teams,
      ...children.map(({ id, name, state, phase, activeTool, activity, startedAt }): Subagent => ({
        id: idOf(owner, run, `helper:${id ?? name}`), name, state: HELPER_STATE[state] ?? 'unknown', phase: activeTool ?? phase, steps: activity, startedAt,
      })),
    ]
  }
}
