import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { closeCanvas, readCanvas, showPage } from 'hobkin/src/cli/canvas.mjs'
import { sessionCanvasOwner } from 'hobkin/src/cli/canvas-owner.mjs'
import type { HostContext } from '#host/integration-contract.ts'
import type { CanvasAction, CanvasClaim, CanvasControl, CanvasRequest } from '../protocol.ts'
import type { BrowserStep } from './steps.ts'

export interface CanvasStepOutcome {
  do: string
  ok: boolean
  text: string
}

function controlLabel(steps: readonly BrowserStep[]): string {
  if (steps.length > 1) return `Running ${steps.length} steps`
  const step = steps[0]
  if (!step) return 'Working'
  switch (step.do) {
    case 'open': return step.file ? 'Opening local file' : 'Opening page'
    case 'read': return 'Reading page'
    case 'click': return 'Clicking'
    case 'dblclick': return 'Double-clicking'
    case 'rightclick': return 'Right-clicking'
    case 'hover': return 'Hovering'
    case 'fill': return 'Filling field'
    case 'type': return 'Typing'
    case 'press': return step.repeat && step.repeat > 1 ? `Pressing ${step.key} ×${step.repeat}` : `Pressing ${step.key}`
    case 'select': return 'Selecting option'
    case 'check': return 'Checking control'
    case 'uncheck': return 'Unchecking control'
    case 'drag': return 'Dragging'
    case 'drop': return 'Dropping files'
    case 'paste': return 'Pasting'
    case 'scroll': return 'Scrolling'
    case 'wait': return 'Waiting'
    case 'screenshot': return step.full ? 'Capturing full page' : 'Taking screenshot'
    case 'pdf': return 'Exporting PDF'
    case 'console': return 'Reading console'
    case 'dialog': return 'Handling dialog'
    case 'downloads': return step.wait ? 'Waiting for downloads' : 'Checking downloads'
    case 'zoom': return 'Adjusting zoom'
    case 'find': return 'Finding in page'
    case 'pages': return 'Managing pages'
    case 'signin': return '1Password sign-in'
    case 'upload': return step.files?.length ? 'Uploading files' : 'Opening file picker'
    case 'back': return 'Going back'
    case 'forward': return 'Going forward'
    case 'reload': return 'Reloading page'
    case 'close': return 'Closing canvas'
    default: return 'Working'
  }
}

/** Safety cap for keeping an idle control session when runtime turn state is unavailable. */
const SESSION_IDLE_MS = 180_000
/** Lightweight poll interval while any canvas control session is idle between commands. */
const WATCHDOG_MS = 1_000

interface RuntimeOwnerSnapshot {
  runtime?: { mainFree?: boolean }
  hobkins?: { records?: Record<string, { state?: string; run?: string | null }> }
}

interface ControlEntry {
  count: number
  control: CanvasControl
  startedRun: string | null
  idleSince: number | null
}

/** Only the calling conversation's window can take its request. A closed/hidden canvas never falls back to Chrome. */
export function canvasNavigation(context: HostContext) {
  const waiting = new Map<string, { request: CanvasRequest; payload: CanvasClaim; claimed: boolean; end(text: string, failed?: boolean): void }>()
  const controlling = new Map<string, ControlEntry>()
  let watchdog: ReturnType<typeof setInterval> | null = null
  const find = ({ id, owner }: { id: string; owner: string }) => {
    const job = waiting.get(id)
    return job?.request.owner === owner ? job : undefined
  }

  function ownerTurn(owner: string): { known: boolean; working: boolean; run: string | null } {
    try {
      const app = context.hobkin() as unknown as RuntimeOwnerSnapshot
      if (owner === 'main') {
        if (typeof app?.runtime?.mainFree === 'boolean') {
          const working = !app.runtime.mainFree
          return { known: true, working, run: working ? '#main' : null }
        }
        return { known: false, working: true, run: null }
      }
      const record = app?.hobkins?.records?.[owner]
      if (record && typeof record.state === 'string') {
        const working = record.state === 'working'
        return { known: true, working, run: working ? (record.run ?? owner) : null }
      }
      return { known: false, working: true, run: null }
    } catch {
      return { known: false, working: true, run: null }
    }
  }

  function stopWatchdogIfEmpty(): void {
    if (controlling.size === 0 && watchdog) {
      clearInterval(watchdog)
      watchdog = null
    }
  }

  function pruneEndedControls(): boolean {
    const now = Date.now()
    let removed = false
    for (const [owner, entry] of controlling) {
      if (entry.count > 0) continue
      const turn = ownerTurn(owner)
      const turnEnded = turn.known && (!turn.working || (entry.startedRun !== null && turn.run !== entry.startedRun))
      const expired = entry.idleSince !== null && now - entry.idleSince >= SESSION_IDLE_MS
      if (turnEnded || expired) {
        controlling.delete(owner)
        removed = true
      }
    }
    stopWatchdogIfEmpty()
    return removed
  }

  function ensureWatchdog(): void {
    if (watchdog || controlling.size === 0) return
    watchdog = setInterval(() => {
      if (pruneEndedControls()) context.changed()
    }, WATCHDOG_MS)
    watchdog.unref?.()
  }

  function clearControl(owner: string): void {
    if (!controlling.delete(owner)) return
    stopWatchdogIfEmpty()
    context.changed()
  }

  function beginControl(owner: string, label: string): (succeeded: boolean) => void {
    pruneEndedControls()
    const prev = controlling.get(owner)
    const hadPriorSession = Boolean(prev)
    const turn = ownerTurn(owner)
    const since = prev?.control.since ?? Date.now()
    const startedRun = turn.run ?? prev?.startedRun ?? null
    controlling.set(owner, {
      count: (prev?.count ?? 0) + 1,
      control: { owner, label, live: true, since },
      startedRun,
      idleSince: null,
    })
    ensureWatchdog()
    context.changed()
    let released = false
    return (succeeded: boolean) => {
      if (released) return
      released = true
      const cur = controlling.get(owner)
      if (!cur) return
      const left = Math.max(0, cur.count - 1)
      if (left > 0) {
        controlling.set(owner, { ...cur, count: left })
        context.changed()
        return
      }
      // Never leave a ghost control banner behind when a first/unclaimed call failed.
      if (!succeeded && !hadPriorSession) {
        clearControl(owner)
        return
      }
      const latestTurn = ownerTurn(owner)
      if (latestTurn.known && (!latestTurn.working || (cur.startedRun !== null && latestTurn.run !== cur.startedRun))) {
        clearControl(owner)
        return
      }
      // Keep the control session solidly active while this exact turn keeps working between steps.
      controlling.set(owner, {
        count: 0,
        control: { owner, label: 'Working…', live: false, since: cur.control.since },
        startedRun: cur.startedRun ?? latestTurn.run,
        idleSince: Date.now(),
      })
      ensureWatchdog()
      context.changed()
    }
  }

  function resolveOwner(agent: string): string {
    const owner = agent === '#main' ? 'main' : /^hobkin:([0-9a-f]{8}):\d+$/.exec(agent)?.[1] ?? sessionCanvasOwner(agent)
    if (!owner) throw Error('Only a conversation with its own canvas can navigate it.')
    return owner
  }

  function dispatch(owner: string, revision: number, url: string, payload: CanvasClaim, timeoutMs: number, signal?: AbortSignal): Promise<string> {
    const root = context.dataRoot()
    signal?.throwIfAborted()
    const { state } = readCanvas(root, owner)
    if (state.revision !== revision) throw Error('The canvas changed.')
    const id = randomUUID()
    return new Promise<string>((resolve, reject) => {
      const abort = () => end('Canvas interaction was cancelled.', true)
      const timeout = () => {
        const job = waiting.get(id)
        const claimed = Boolean(job?.claimed)
        context.log(`canvas timeout owner=${owner} rev=${revision} claimed=${claimed}`)
        end(
          claimed
            ? 'The visible canvas started the action but did not finish in time.'
            : 'No visible canvas panel claimed this action. Ensure this conversation and its canvas panel are open on screen.',
          true,
        )
      }
      const end = (text: string, failed = false) => {
        waiting.delete(id)
        clearTimeout(timer)
        signal?.removeEventListener('abort', abort)
        context.changed()
        if (failed) reject(Error(text))
        else resolve(text)
      }
      const timer = setTimeout(timeout, timeoutMs)
      waiting.set(id, { request: { id, owner, revision, url: state.url ?? url }, payload, claimed: false, end })
      signal?.addEventListener('abort', abort, { once: true })
      context.changed()
    })
  }

  function batchTimeout(actions: readonly CanvasAction[]): number {
    let ms = 20_000
    for (const action of actions) {
      if (action.do === 'upload') ms = Math.max(ms, action.files?.length ? ms + 25_000 : 250_000)
      else if (action.do === 'drop' || action.do === 'paste' || action.do === 'pdf') ms += 25_000
      else if (action.do === 'downloads' && action.wait) ms += (action.timeoutMs ?? 15_000) + 5_000
      else if (action.do === 'screenshot' && action.full) ms += 25_000
      else if (action.do === 'signin') ms = Math.max(ms, 55_000)
      else if (action.do === 'wait') ms += typeof action.ms === 'number' ? action.ms + 2_000 : 26_000
      else if (action.do === 'press') {
        const rep = action.repeat ?? 1
        const each = (action.holdMs ?? 40) + (action.delayMs ?? 25) + 40
        ms += rep * each + 1_000
      } else if (action.do === 'fill' || action.do === 'type') {
        ms += Math.min(action.text.length * 35, 10_000) + 1_500
      } else ms += 1_200
    }
    return Math.min(ms, 300_000)
  }

  async function runSingle(agent: string, step: BrowserStep, signal?: AbortSignal): Promise<string> {
    const owner = resolveOwner(agent)
    signal?.throwIfAborted()
    if (!context.connected()) throw Error('No Hobkin window is connected.')
    const root = context.dataRoot()
    if (step.do === 'open') {
      if (step.file) {
        if (!context.openLocalFile) throw Error('Opening local files is unavailable on this host.')
        const opened = context.openLocalFile(owner, step.file)
        context.changed()
        return `Opened local file in your canvas (${opened.title ?? step.file}).`
      }
      showPage(root, owner, { url: step.url! })
      context.changed()
      return 'Requested this page in your canvas.'
    }
    if (step.do === 'close') {
      closeCanvas(root, owner)
      clearControl(owner)
      return 'Closed your canvas.'
    }
    if (step.do === 'wait' && 'ms' in step) {
      await delay(step.ms, undefined, { signal })
      return 'Wait ended.'
    }
    if (step.do === 'help') {
      throw Error('help is not a canvas interaction.')
    }
    const action: CanvasAction = step as CanvasAction
    const { state } = readCanvas(root, owner)
    if (!state.open || state.kind !== 'page' || !state.url) throw Error('Open a page in your canvas first.')
    const timeoutMs = batchTimeout([action])
    if (step.do !== 'wait') return dispatch(owner, state.revision, state.url, action, timeoutMs, signal)
    const deadline = Date.now() + 25_000
    while (Date.now() < deadline) {
      if (await dispatch(owner, state.revision, state.url, action, 20_000, signal) === 'found') {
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
    const release = beginControl(owner, controlLabel(steps))

    try {
      let i = 0
      while (i < steps.length) {
        const step = steps[i]!
        if (step.do === 'open' || step.do === 'close' || step.do === 'help') {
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
          if (next.do === 'open' || next.do === 'close' || next.do === 'help') break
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
        if (!state.open || state.kind !== 'page' || !state.url) {
          results.push({ do: batch[0]!.do, ok: false, text: 'Open a page in your canvas first.' })
          break
        }

        try {
          const raw = await dispatch(owner, state.revision, state.url, batch, batchTimeout(batch), signal)
          const parsed = JSON.parse(raw) as CanvasStepOutcome[]
          if (!Array.isArray(parsed)) throw Error('Invalid batch response from canvas.')
          results.push(...parsed)
          if (parsed.some(item => !item.ok)) break
        } catch (error) {
          results.push({ do: batch[0]!.do, ok: false, text: error instanceof Error ? error.message : String(error) })
          break
        }
      }
    } finally {
      const unclaimed = results.some(item => !item.ok && /No visible canvas panel claimed/i.test(item.text))
      const succeeded = results.some(item => item.ok) && !unclaimed
      release(succeeded)
      if (steps.at(-1)?.do === 'close') clearControl(owner)
    }

    return results
  }

  return {
    requests: () => [...waiting.values()].map(job => job.request),
    controls: () => {
      pruneEndedControls()
      return [...controlling.values()].map(entry => entry.control)
    },
    release(key: { owner: string }) {
      clearControl(key.owner)
      return null
    },
    close: () => {
      controlling.clear()
      stopWatchdogIfEmpty()
      for (const job of waiting.values()) job.end('Browser host closed.', true)
    },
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
