import type { AgentError, CloseAnswer, ReopenAnswer } from '#shared/remote/history.ts'
import { visibleMetadata } from './principal.ts'

/** An agent as hobkin keeps it, also after it ended. */
export interface KeptAgent {
  readonly state?: string
  readonly run?: string | null
}

export interface ClosingOptions {
  /** As it is kept now. Undefined for an id hobkin does not have. */
  kept: (id: string) => Promise<KeptAgent | undefined>
  /** Whether someone it started is still at work. They can outlive its own turn. */
  hasHelpersOut: (id: string, agent: KeptAgent) => boolean
  /**
   * Ends it. With `idle`, one that works goes on and this is false. Looking and ending are one step, and nothing ends
   * once the signal is aborted.
   */
  end: (id: string, how: { idle: boolean; signal: AbortSignal }) => Promise<boolean>
  reopen: (id: string) => Promise<unknown>
  /** Resolves once the phone's lists show what just changed. */
  shown: () => Promise<unknown>
}

/** What the phone may do with a whole agent: close it, and open it again from History. */
export interface AgentClosing {
  /** `stop` is the user's yes to closing one at work. The signal is the phone's connection: without it, it asks for nothing any more. */
  close: (id: string, how: { stop: boolean; signal: AbortSignal }) => Promise<CloseAnswer>
  reopen: (id: string) => Promise<ReopenAnswer>
}

/** Why hobkin does not open one again, by the code its runtime gives. */
const REFUSED: Readonly<Record<string, AgentError>> = { STILL_CLOSING: 'closing', HOBKINS_FULL: 'full', SESSION_UNAVAILABLE: 'unavailable' }

export function agentClosing({ kept, hasHelpersOut, end, reopen, shown }: ClosingOptions): AgentClosing {
  const find = async (id: string) => {
    const agent = await kept(id)
    return agent && visibleMetadata(agent) ? agent : undefined
  }
  return {
    async close(id, { stop, signal }) {
      const agent = await find(id)
      if (!agent) return { status: 'denied', error_code: 'not_found' }
      if (agent.state !== 'ended') {
        if (!stop && hasHelpersOut(id, agent)) return { status: 'working' }
        try {
          if (!(await end(id, { idle: !stop, signal }))) return { status: 'working' }
        } catch (error) {
          // It may have been closed on the Mac at the same moment, or only the tidying up after it went wrong.
          if ((await find(id))?.state !== 'ended') throw error
        }
      }
      await shown()
      return { status: 'closed' }
    },
    async reopen(id) {
      if (!(await find(id))) return { status: 'denied', error_code: 'not_found' }
      try {
        await reopen(id)
      } catch (error) {
        const error_code = REFUSED[String((error as { code?: unknown } | null)?.code)]
        if (!error_code) throw error
        return { status: 'error', error_code }
      }
      await shown()
      return { status: 'open' }
    },
  }
}
