import type { PiSessionEvent } from 'hobkin/src/cli/application.mjs'
import type { ActivityEntry, JobActivity } from '#shared/protocol/activity.ts'
import type { ToolCall } from './integration-contract.ts'

/** The `agent` of a call hobkin's main conversation made. */
export const MAIN_AGENT = '#main'

/** What a tool gave back as text: Pi's result holds text blocks, and an older shape may be the text itself. */
function outputOf(result: unknown): string | undefined {
  if (typeof result === 'string') return result
  const content = (result as { content?: unknown } | null | undefined)?.content
  if (!Array.isArray(content)) return undefined
  const text = content.flatMap((block: unknown) => {
    const { type, text } = (block ?? {}) as { type?: unknown; text?: unknown }
    return type === 'text' && typeof text === 'string' ? [text] : []
  })
  return text.length ? text.join('\n') : undefined
}

export interface ToolCallOptions {
  /**
   * The first look at the runs' activity only takes note of what is there, giving the calls still running but not the
   * ones that already ended: they ended before this watcher began. A host starting over would otherwise tell every
   * integration about the whole past. Off by default.
   */
  skipFirstLook?: boolean
}

type Phase = 'started' | 'ended'

/**
 * Turns what agents do into the tool calls an integration hears (`onToolCall`): each call is given once as it starts
 * and once as it ends. A call first seen already ended gives only its end. The main conversation's calls come from
 * Pi's events, with their arguments as Pi gave them; each run's come from its activity feed in the snapshot's
 * `jobActivity`, with the arguments as the JSON text hobkin keeps. Nothing here knows who listens.
 */
export class ToolCallWatcher {
  private readonly phases = new Map<string, Phase>()
  private readonly runPhases = new Map<string, Map<string, Phase>>()
  private readonly seenEntries = new Map<string, readonly ActivityEntry[]>()
  private lastJobs: JobActivity | undefined = undefined
  private looked = false
  private readonly skipFirstLook: boolean
  private readonly emit: (call: ToolCall) => void

  constructor(emit: (call: ToolCall) => void, { skipFirstLook = false }: ToolCallOptions = {}) {
    this.emit = emit
    this.skipFirstLook = skipFirstLook
  }

  /** One of Pi's session events from hobkin's main conversation. Any other event is ignored. */
  event(event: PiSessionEvent): void {
    if (event.type !== 'tool_execution_start' && event.type !== 'tool_execution_end') return
    const id = typeof event.toolCallId === 'string' ? event.toolCallId : ''
    if (!id) return
    const name = typeof event.toolName === 'string' ? event.toolName : ''
    const key = `${MAIN_AGENT}\0${id}`
    if (event.type === 'tool_execution_start') {
      if (this.phases.has(key)) return
      this.phases.set(key, 'started')
      this.emit({ agent: MAIN_AGENT, id, name, args: event.args, state: 'running' })
      return
    }
    // The main conversation gives each call's end once, so the note of it is not kept.
    this.phases.delete(key)
    const output = outputOf(event.result)
    this.emit({ agent: MAIN_AGENT, id, name, args: event.args, state: event.isError === true ? 'failed' : 'completed', ...(output === undefined ? {} : { output }) })
  }

  /** The runs' activity as the snapshot holds it now, looked at on every publish. */
  activity(jobs: JobActivity | undefined): void {
    const first = !this.looked
    this.looked = true
    if (!first && jobs === this.lastJobs) return
    this.lastJobs = jobs
    if (!jobs) {
      if (this.runPhases.size) {
        this.runPhases.clear()
        this.seenEntries.clear()
      }
      return
    }
    let hasRunKey = false
    for (const agent in jobs) {
      if (agent === MAIN_AGENT || !Object.hasOwn(jobs, agent)) continue
      const entries = jobs[agent]
      if (!Array.isArray(entries)) continue
      hasRunKey = true
      if (!first && this.seenEntries.get(agent) === entries) continue
      this.seenEntries.set(agent, entries)
      let agentPhases = this.runPhases.get(agent)
      if (!agentPhases) {
        agentPhases = new Map<string, Phase>()
        this.runPhases.set(agent, agentPhases)
      }
      let present: Set<string> | null = agentPhases.size > 0 ? new Set<string>() : null
      for (let i = 0; i < entries.length; i++) {
        const entry = entries[i]
        if (entry?.kind !== 'tool' || typeof entry.id !== 'string') continue
        present?.add(entry.id)
        this.see(agent, entry, agentPhases, first && this.skipFirstLook)
      }
      if (present) {
        for (const id of agentPhases.keys()) if (!present.has(id)) agentPhases.delete(id)
      }
    }
    if (!hasRunKey) {
      if (this.runPhases.size) {
        this.runPhases.clear()
        this.seenEntries.clear()
      }
      return
    }
    // A run that has gone from the snapshot is forgotten.
    for (const agent of this.runPhases.keys()) {
      if (!Object.hasOwn(jobs, agent) || !Array.isArray(jobs[agent])) {
        this.runPhases.delete(agent)
        this.seenEntries.delete(agent)
      }
    }
  }

  private see(agent: string, entry: ActivityEntry, agentPhases: Map<string, Phase>, history: boolean): void {
    const phase = agentPhases.get(entry.id)
    if (phase === 'ended') return
    const ended = entry.state === 'completed' || entry.state === 'failed'
    if (ended) {
      agentPhases.set(entry.id, 'ended')
      if (!history) this.emit(this.callOf(agent, entry.id.startsWith('tool:') ? entry.id.slice(5) : entry.id, entry, entry.state as 'completed' | 'failed'))
      return
    }
    if (phase === 'started') return
    agentPhases.set(entry.id, 'started')
    this.emit(this.callOf(agent, entry.id.startsWith('tool:') ? entry.id.slice(5) : entry.id, entry, 'running'))
  }

  private callOf(agent: string, id: string, entry: ActivityEntry, state: ToolCall['state']): ToolCall {
    return { agent, id, name: entry.name ?? '', args: entry.input, state, ...(state !== 'running' && entry.output !== undefined ? { output: entry.output } : {}) }
  }
}
