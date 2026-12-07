import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { closeCanvas, readCanvas, showPage } from 'hobkin/src/cli/canvas.mjs'
import { sessionCanvasOwner } from 'hobkin/src/cli/canvas-owner.mjs'
import type { HostContext } from '#host/integration-contract.ts'
import type { CanvasAction, CanvasClaim, CanvasRequest } from '../protocol.ts'
import type { BrowserStep } from './engine.ts'

export interface CanvasStepOutcome {
  do: string
  ok: boolean
  text: string
}

/** Only the calling conversation's window can take its request. A closed/hidden canvas never falls back to Chrome. */
export function canvasNavigation(context: HostContext) {
  const waiting = new Map<string, { request: CanvasRequest; payload: CanvasClaim; claimed: boolean; end(text: string, failed?: boolean): void }>()
  const find = ({ id, owner }: { id: string; owner: string }) => {
    const job = waiting.get(id)
    return job?.request.owner === owner ? job : undefined
  }

  function resolveOwner(agent: string): string {
    const owner = agent === '#main' ? 'main' : /^hobkin:([0-9a-f]{8}):\d+$/.exec(agent)?.[1] ?? sessionCanvasOwner(agent)
    if (!owner) throw Error('Only a conversation with its own canvas can navigate it.')
    return owner
  }

  function dispatch(owner: string, revision: number, payload: CanvasClaim, timeoutMs: number, signal?: AbortSignal): Promise<string> {
    const root = context.dataRoot()
    signal?.throwIfAborted()
    if (readCanvas(root, owner).state.revision !== revision) throw Error('The canvas changed.')
    const id = randomUUID()
    return new Promise<string>((resolve, reject) => {
      const abort = () => end('Canvas interaction was cancelled.', true)
      const timeout = () => end('The visible canvas did not confirm the action. Inspect it before retrying.', true)
      const end = (text: string, failed = false) => {
        waiting.delete(id)
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        context.changed()
        if (failed) reject(Error(text))
        else resolve(text)
      }
      const timer = setTimeout(timeout, timeoutMs)
      waiting.set(id, { request: { id, owner, revision }, payload, claimed: false, end })
      signal?.addEventListener('abort', abort, { once: true })
      context.changed()
    })
  }

  function batchTimeout(actions: readonly CanvasAction[]): number {
    let ms = 20_000
    for (const action of actions) {
      if (action.do === 'upload') ms = Math.max(ms, 250_000)
      else if (action.do === 'signin') ms = Math.max(ms, 55_000)
      else if (action.do === 'wait') ms += typeof action.ms === 'number' ? action.ms + 2_000 : 26_000
      else ms += 1_000
    }
    return Math.min(ms, 300_000)
  }

  async function runSingle(agent: string, step: BrowserStep, signal?: AbortSignal): Promise<string> {
    const owner = resolveOwner(agent)
    signal?.throwIfAborted()
    if (!context.connected()) throw Error('No Hobkin window is connected.')
    const root = context.dataRoot()
    if (step.do === 'open') {
      showPage(root, owner, { url: step.url })
      return 'Requested this page in your canvas.'
    }
    if (step.do === 'close') {
      closeCanvas(root, owner)
      return 'Closed your canvas.'
    }
    if (step.do === 'wait' && 'ms' in step) {
      await delay(step.ms, undefined, { signal })
      return 'Wait ended.'
    }
    if (step.do === 'eval' || step.do === 'help') {
      throw Error(`${step.do} is not a canvas interaction.`)
    }
    const action: CanvasAction = step as CanvasAction
    const { state } = readCanvas(root, owner)
    if (!state.open || state.kind !== 'page') throw Error('Open a page in your canvas first.')
    const timeoutMs = batchTimeout([action])
    if (step.do !== 'wait') return dispatch(owner, state.revision, action, timeoutMs, signal)
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
      if (await dispatch(owner, state.revision, action, 20_000, signal) === 'found') {
        return 'The wait condition is true in the visible canvas.'
      }
      await delay(100, undefined, { signal })
    }
    throw Error('The canvas wait condition did not become true.')
  }

  /**
   * Executes a whole list of steps in the visible canvas. Contiguous in-webview steps are sent together in ONE
   * claim/IPC batch (`CanvasAction[]`) so multi-step interactions run in milliseconds instead of one round-trip per step.
   */
  async function runSteps(agent: string, steps: readonly BrowserStep[], signal?: AbortSignal): Promise<CanvasStepOutcome[]> {
    const owner = resolveOwner(agent)
    signal?.throwIfAborted()
    if (!context.connected()) throw Error('No Hobkin window is connected.')
    const root = context.dataRoot()
    const results: CanvasStepOutcome[] = []

    let i = 0
    while (i < steps.length) {
      const step = steps[i]!
      if (step.do === 'open' || step.do === 'close' || step.do === 'eval' || step.do === 'help') {
        try {
          results.push({ do: step.do, ok: true, text: await runSingle(agent, step, signal) })
        } catch (error) {
          results.push({ do: step.do, ok: false, text: error instanceof Error ? error.message : String(error) })
          break
        }
        i++
        continue
      }

      // Collect all contiguous in-canvas actions into one batch.
      const batch: CanvasAction[] = []
      while (i < steps.length) {
        const next = steps[i]!
        if (next.do === 'open' || next.do === 'close' || next.do === 'eval' || next.do === 'help') break
        batch.push(next as CanvasAction)
        i++
      }

      if (batch.length === 1) {
        const only = batch[0]!
        try {
          results.push({ do: only.do, ok: true, text: await runSingle(agent, only as BrowserStep, signal) })
        } catch (error) {
          results.push({ do: only.do, ok: false, text: error instanceof Error ? error.message : String(error) })
          break
        }
        continue
      }

      const { state } = readCanvas(root, owner)
      if (!state.open || state.kind !== 'page') {
        results.push({ do: batch[0]!.do, ok: false, text: 'Open a page in your canvas first.' })
        break
      }

      try {
        const raw = await dispatch(owner, state.revision, batch, batchTimeout(batch), signal)
        const parsed = JSON.parse(raw) as CanvasStepOutcome[]
        if (!Array.isArray(parsed)) throw Error('Invalid batch response from canvas.')
        results.push(...parsed)
        if (parsed.some(item => !item.ok)) break
      } catch (error) {
        results.push({ do: batch[0]!.do, ok: false, text: error instanceof Error ? error.message : String(error) })
        break
      }
    }

    return results
  }

  return {
    requests: () => [...waiting.values()].map(job => job.request),
    close: () => { for (const job of waiting.values()) job.end('Browser host closed.', true) },
    claim(key: { id: string; owner: string }): CanvasClaim | null {
      const job = find(key)
      if (!job || job.claimed) return null
      job.claimed = true
      return job.payload
    },
    finish(key: { id: string; owner: string; text: string; failed?: boolean }) {
      const job = find(key)
      if (job?.claimed) job.end(key.text, key.failed)
      return null
    },
    run: runSingle,
    runSteps,
  }
}
