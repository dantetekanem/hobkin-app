import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import type { RoutineBrowserGrant } from 'hobkin/src/cli/routine-browser.mjs'
import type { HostContext } from '#host/integration-contract.ts'
import type { RoutineAction, RoutineClaim, RoutineRequest, RoutineResult } from '../protocol.ts'
import type { CanvasStepOutcome } from './canvas.ts'
import type { BrowserStep } from './steps.ts'

interface Pending {
  id: string
  step: RoutineAction
  claimed: boolean
  end(result: CanvasStepOutcome): void
}
interface Seat {
  grant: RoutineBrowserGrant
  lease: string
  pending?: Pending
  revoke(): void
}

// Validate the entire batch before the first navigation. No OS input, uploads or stored logins.
function allowed(step: BrowserStep, grant: RoutineBrowserGrant): RoutineAction | { do: 'wait'; ms: number } {
  switch (step.do) {
    case 'open':
      if (!step.url) throw Error('Routines can only open approved https sites, never local files.')
      if (!grant.origins.includes(new URL(step.url).origin)) throw Error('This site is not in the routine’s approved browserOrigins.')
      return { do: 'open', url: step.url }
    case 'read': case 'scroll': return step
    case 'close': case 'handoff': return { do: step.do }
    case 'wait': if ('ms' in step) return step; break
    case 'click':
      if (step.on && /^e\d+$/.test(step.on) && !step.button && !step.modifiers && !step.clicks) return { do: 'click', on: step.on }
      break
    case 'select': if (/^e\d+$/.test(step.on) && step.option && !step.options) return { do: 'select', on: step.on, option: step.option }; break
    case 'screenshot': if (!step.annotate && !step.full && !step.on) return { do: 'screenshot' }; break
  }
  throw Error(`This routine cannot use that ${step.do} action. Use open, read, scroll, click or select by ref, wait in ms, screenshot, handoff or close.`)
}

/** Run credentials never leave the host. The window sees only a disposable view id and the current step id. */
export function routineNavigation(context: HostContext, lookup: (agent: string) => RoutineBrowserGrant | undefined) {
  const seats = new Map<RoutineBrowserGrant, Seat>()
  const stopped = new WeakSet<RoutineBrowserGrant>()
  const expired = 'The routine browser authorization ended.'
  let closed = false

  function retire(seat: Seat, reason: string) {
    if (seats.get(seat.grant) !== seat) return
    seats.delete(seat.grant)
    seat.grant.signal.removeEventListener('abort', seat.revoke)
    if (seat.pending) seat.pending.end({ do: seat.pending.step.do, text: reason, ok: false })
    else context.changed()
  }

  function current(grant: RoutineBrowserGrant) {
    return !closed && !grant.signal.aborted && lookup(grant.run) === grant
  }

  function find({ lease, id }: RoutineRequest) {
    const seat = [...seats.values()].find(s => s.lease === lease && s.pending?.id === id)
    if (!seat) return
    if (!current(seat.grant)) {
      seat.revoke()
      return
    }
    return seat.pending ? { seat, pending: seat.pending } : undefined
  }

  function dispatch(seat: Seat, step: RoutineAction, signal: AbortSignal): Promise<CanvasStepOutcome> {
    signal.throwIfAborted()
    return new Promise(resolve => {
      // A late result may correspond to a real navigation, so never replay it or continue the batch.
      const fail = (reason: string) => {
        stopped.add(seat.grant)
        retire(seat, reason)
      }
      const cancel = () => fail('Routine browser call cancelled.')
      const timer = setTimeout(() => fail('The isolated routine browser did not respond. Collection was not verified.'), 45_000)
      seat.pending = {
        id: randomUUID(), step, claimed: false,
        end(outcome) {
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          delete seat.pending
          resolve(outcome)
          context.changed()
        },
      }
      signal.addEventListener('abort', cancel, { once: true })
      context.changed()
    })
  }

  async function runSteps(grant: RoutineBrowserGrant, steps: BrowserStep[], caller?: AbortSignal) {
    const actions = steps.map(step => allowed(step, grant))
    if (actions.slice(0, -1).some(step => step.do === 'handoff')) throw Error('A routine handoff must be the last step.')
    const results: CanvasStepOutcome[] = []
    const signal = caller ? AbortSignal.any([grant.signal, caller]) : grant.signal
    for (const step of actions) {
      if (!current(grant)) throw Error(expired)
      if (stopped.has(grant)) throw Error('Routine browser stopped or handed off. Do not retry.')
      if (!context.connected()) throw Error('The Hobkin app is not connected. Routine browser unavailable.')
      signal.throwIfAborted()
      if (step.do === 'wait') {
        await delay(step.ms, undefined, { signal })
        results.push({ do: step.do, text: 'Wait ended.', ok: true })
        continue
      }
      let seat = seats.get(grant)
      if (!seat) {
        if (step.do !== 'open') throw Error('Open an approved page in the routine browser first.')
        const created: Seat = { grant, lease: randomUUID(), revoke: () => retire(created, expired) }
        seats.set(grant, created)
        grant.signal.addEventListener('abort', created.revoke, { once: true })
        seat = created
      }
      const result = await dispatch(seat, step, signal)
      results.push(result)
      if (!result.ok || step.do === 'handoff') break
    }
    return results
  }

  return {
    runSteps,
    state: () => [...seats.values()].map(({ lease, pending }) => ({ lease, ...(pending && { id: pending.id }) })),
    claim(key: RoutineRequest): RoutineClaim | null {
      const job = find(key)
      if (!job || job.pending.claimed) return null
      job.pending.claimed = true
      return { origins: job.seat.grant.origins, step: job.pending.step }
    },
    finish(result: RoutineRequest & RoutineResult & { failed?: boolean }) {
      const job = find(result)
      if (!job?.pending.claimed) return null
      const { pending, seat } = job
      const verb = pending.step.do
      const ok = !result.failed && result.handedOff === (verb === 'handoff')
      if (result.handedOff) stopped.add(seat.grant)
      pending.end({ do: verb, ok, text: result.text })
      if (result.handedOff || verb === 'close' || (verb === 'open' && !ok)) retire(seat, expired)
      return null
    },
    close() {
      closed = true
      for (const seat of seats.values()) seat.revoke()
    },
  }
}
