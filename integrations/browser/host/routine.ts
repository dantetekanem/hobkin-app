import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { isRoutineLookup, ROUTINE_BACKOFF_MS, ROUTINE_PHASE_MS, type RoutineBrowserGrant } from 'hobkin/src/cli/routine-browser.mjs'
import type { HostContext } from '#host/integration-contract.ts'
import type { RoutineAction, RoutineClaim, RoutineDispatch, RoutineReply, RoutineRequest } from '../protocol.ts'
import type { CanvasStepOutcome } from './canvas.ts'
import type { BrowserStep } from './steps.ts'

interface Outcome extends CanvasStepOutcome {
  attempts?: number
  code?: 'routine_timeout' | 'routine_page_changed'
}

type Reply = Omit<Outcome, 'do'>
type Stop = 'blocked' | 'handed off' | 'stopped' | 'timed out'

interface Pending {
  id?: string
  step: RoutineDispatch
  claimed: boolean
  claim(): void
  timeout(phase: 'claimed' | 'unclaimed' | 'disconnected' | 'load' | 'read'): void
  end(result: Reply): void
}
interface Seat {
  grant: RoutineBrowserGrant
  lease: string
  needsRead?: boolean
  pending?: Pending
  late: Set<string>
  revoke(): void
}

// Page text may veto automation, never authorize a retry. The routine can still hand the page to the user.
const humanCheck = /\b(?:verify (?:that )?you(?:['’]re| are) (?:a )?human|human verification|verification required|captcha|i['’]m not a robot)\b/i
const automationBlock = /\b(?:access denied|automation (?:is )?block(?:ed)?|automated (?:access|requests|traffic) (?:is |are )?(?:blocked|denied|prohibited))\b/i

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
  const stopped = new WeakMap<RoutineBrowserGrant, Stop>()
  const expired = 'The routine browser authorization ended.'
  let closed = false

  function retire(seat: Seat, reply: Reply) {
    if (seats.get(seat.grant) !== seat) return
    seats.delete(seat.grant)
    seat.grant.signal.removeEventListener('abort', seat.revoke)
    if (seat.pending) seat.pending.end(reply)
    else context.changed()
  }

  function current(grant: RoutineBrowserGrant) {
    return !closed && !grant.signal.aborted && lookup(grant.run) === grant
  }

  function find(lease: string) {
    const seat = [...seats.values()].find(s => s.lease === lease)
    if (seat && !current(seat.grant)) {
      seat.revoke()
      return
    }
    return seat
  }

  function stop(grant: RoutineBrowserGrant, text: string) {
    stopped.set(grant, 'stopped')
    const seat = seats.get(grant)
    if (seat) retire(seat, { text, ok: false })
  }

  function dispatch(seat: Seat, step: RoutineAction, signal: AbortSignal, budget?: { attempts: number }): Promise<Outcome> {
    signal.throwIfAborted()
    return new Promise(resolve => {
      let timer: ReturnType<typeof setTimeout>
      const cancel = () => stop(seat.grant, 'Routine browser call cancelled.')
      const arm = () => {
        clearTimeout(timer)
        timer = setTimeout(() => pending.timeout(pending.claimed ? 'claimed' : 'unclaimed'), ROUTINE_PHASE_MS)
      }
      const send = () => {
        if (!current(seat.grant)) return seat.revoke()
        if (signal.aborted) return cancel()
        if (!context.connected()) return pending.timeout('disconnected')
        pending.id = randomUUID()
        pending.claimed = false
        arm()
        context.changed()
      }
      const pending: Pending = {
        step, claimed: false,
        claim() {
          pending.claimed = true
          // Waiting for the window must not eat the native load + WebKit budget.
          if (budget) arm()
        },
        timeout(phase) {
          const attempt = budget?.attempts ?? 1
          context.log(`routine browser timeout step=${pending.step.do} phase=${phase} attempt=${attempt} connected=${context.connected()}`)
          if (!current(seat.grant)) return seat.revoke()
          if (!budget) return stop(seat.grant, 'The isolated routine browser did not respond. Collection was not verified. Do not retry.')
          const pause = ROUTINE_BACKOFF_MS[attempt - 1]
          if (pause === undefined) {
            stopped.set(seat.grant, 'timed out')
            return retire(seat, {
              ok: false, code: 'routine_timeout',
              text: `Routine browser timed out after ${attempt} attempts. Collection was not verified. Do not retry.`,
            })
          }
          // A claim may have issued a navigation. Only inspect its receipt on this lease; never open again.
          if (pending.claimed && pending.id) {
            if (phase === 'claimed') seat.late.add(pending.id)
            if (pending.step.do === 'open') pending.step = { do: 'confirmopen', id: pending.id, url: pending.step.url }
          }
          clearTimeout(timer)
          delete pending.id
          pending.claimed = false
          timer = setTimeout(() => {
            budget.attempts++
            send()
          }, pause)
          context.changed()
        },
        end(outcome) {
          clearTimeout(timer)
          signal.removeEventListener('abort', cancel)
          delete seat.pending
          resolve({ ...outcome, do: step.do })
          context.changed()
        },
      }
      seat.pending = pending
      signal.addEventListener('abort', cancel, { once: true })
      send()
    })
  }

  async function runSteps(grant: RoutineBrowserGrant, steps: BrowserStep[], caller?: AbortSignal) {
    const actions = steps.map(step => allowed(step, grant))
    if (actions.slice(0, -1).some(step => step.do === 'handoff')) throw Error('A routine handoff must be the last step.')
    const budget = isRoutineLookup(actions) ? { attempts: 1 } : undefined
    const results: Outcome[] = []
    const signal = caller ? AbortSignal.any([grant.signal, caller]) : grant.signal
    for (const step of actions) {
      if (!current(grant)) throw Error(expired)
      let seat = seats.get(grant)
      const stopReason = stopped.get(grant)
      if (stopReason && !(stopReason === 'blocked' && seat && actions.length === 1 && step.do === 'handoff')) {
        throw Error(`Routine browser ${stopReason}. Do not retry.`)
      }
      if (signal.aborted) stop(grant, 'Routine browser call cancelled.')
      signal.throwIfAborted()
      // Never resume the batch or let queued input run against the old controls.
      if (seat?.needsRead && !(actions.length === 1 && (step.do === 'close' || step.do === 'handoff' ||
        (step.do === 'read' && step.what === 'all' && !step.within)))) {
        throw Error('Page changed before clicking. Read --all separately and check the new controls. Do not replay the batch.')
      }
      if (!budget && !context.connected()) throw Error('The Hobkin app is not connected. Routine browser unavailable.')
      if (step.do === 'wait') {
        try {
          await delay(step.ms, undefined, { signal })
        } catch (error) {
          if (signal.aborted) stop(grant, 'Routine browser call cancelled.')
          throw error
        }
        results.push({ do: step.do, text: 'Wait ended.', ok: true })
        continue
      }
      if (!seat) {
        if (step.do !== 'open') throw Error('Open an approved page in the routine browser first.')
        const created: Seat = { grant, lease: randomUUID(), late: new Set(), revoke: () => stop(grant, expired) }
        seats.set(grant, created)
        grant.signal.addEventListener('abort', created.revoke, { once: true })
        seat = created
      }
      const result = await dispatch(seat, step, signal, budget)
      results.push(result)
      if (!result.ok || step.do === 'handoff') break
    }
    const last = results.at(-1)
    if (last && budget && budget.attempts > 1) last.attempts = budget.attempts
    return results
  }

  return {
    runSteps,
    state: () => [...seats.values()].map(({ lease, pending }) => ({ lease, ...(pending?.id && { id: pending.id }) })),
    claim({ lease, id }: RoutineRequest): RoutineClaim | null {
      const seat = find(lease)
      const pending = seat?.pending
      if (!seat || !pending || pending.id !== id || pending.claimed) return null
      pending.claim()
      return { origins: seat.grant.origins, step: pending.step }
    },
    finish(result: RoutineReply) {
      const seat = find(result.lease)
      if (!seat) return null
      const pending = seat.pending
      const late = seat.late.delete(result.id)
      if (!late && (!pending?.claimed || pending.id !== result.id)) return null
      // Late content cannot complete another request, but a genuine stop always wins.
      if (result.handedOff || (!late && pending?.step.do === 'handoff')) {
        stopped.set(seat.grant, result.handedOff ? 'handed off' : 'stopped')
        retire(seat, {
          ok: !late && !result.failed && !result.timeout && result.handedOff && pending?.step.do === 'handoff',
          text: late ? 'Routine browser handed off. Do not retry.' : result.text,
        })
        return null
      }
      if (humanCheck.test(result.text) || automationBlock.test(result.text)) {
        stopped.set(seat.grant, 'blocked')
        const reason = late ? 'A previous step reported a verification or automation block.' : result.text
        pending?.end({ ok: false, text: `${reason} Automation stopped. Do not retry. Hand off the page to the user.` })
        return null
      }
      if (/\bdo not retry\b/i.test(result.text)) {
        stop(seat.grant, late ? 'Routine browser stopped. Do not retry.' : result.text)
        return null
      }
      if (late || !pending) return null
      const verb = pending.step.do
      if (result.staleClick) {
        if (verb !== 'click' || !result.failed || result.timeout || stopped.has(seat.grant)) {
          stop(seat.grant, result.text)
        } else {
          seat.needsRead = true
          pending.end({ ok: false, code: 'routine_page_changed', text: result.text })
        }
      } else if (result.failed && (result.timeout === 'load' || (verb === 'read' && result.timeout === 'read'))) {
        pending.timeout(result.timeout)
      } else if (result.failed || result.timeout) {
        stop(seat.grant, result.text)
      } else if (verb === 'close') {
        retire(seat, { ok: true, text: result.text })
      } else {
        if (verb === 'read') delete seat.needsRead
        pending.end({ ok: true, text: result.text })
      }
      return null
    },
    close() {
      closed = true
      for (const seat of seats.values()) seat.revoke()
    },
  }
}
