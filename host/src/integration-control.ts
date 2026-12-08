import { execFile } from 'node:child_process'

export type IntegrationControlError = 'invalid' | 'forbidden' | 'unauthorized' | 'unavailable' | 'stale' | 'cancelled' | 'busy' | 'unconfirmed'
export interface IntegrationControlRequest { v: 1; id: string; running: boolean; preview: boolean }
export interface IntegrationControlChange { id: string; previous: boolean; running: boolean }
/** A preview describes intent only. Non-preview success reports the reread runtime state; unconfirmed means do not retry. */
export interface IntegrationControlImpact {
  screens: readonly string[] | null
  workflows: readonly string[] | null
  workflowFolder: boolean | null
}
export type IntegrationControlResult = { ok: true; home: string; preview: boolean; impact?: IntegrationControlImpact } & IntegrationControlChange | { ok: false; error: { code: IntegrationControlError } }

export const controlFailure = (code: IntegrationControlError): IntegrationControlResult => ({ ok: false, error: { code } })

export function isIntegrationControlRequest(body: unknown): body is IntegrationControlRequest {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return false
  const { v, id, running, preview } = body as Partial<IntegrationControlRequest>
  return Object.keys(body).length === 4 && v === 1 && typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)
    && typeof running === 'boolean' && typeof preview === 'boolean'
}

export interface IntegrationControlSeat {
  home: string
  epoch: string
  catalog: readonly { id: string; running: boolean }[]
  impactSource?: {
    epoch: string
    details: readonly { id: string; declaredScreens: readonly string[]; workflowFolder: boolean }[]
    reviewedScreens?: readonly { id: string; integration: string }[]
    workflowRows?: readonly unknown[]
  }
}

/** Fixed, metadata-only projection of the same live seat. No handler inspection. */
function previewImpact(seat: IntegrationControlSeat, change: IntegrationControlChange): IntegrationControlImpact | undefined {
  const source = seat.impactSource
  if (!source || source.epoch !== seat.epoch) return undefined
  const matches = source.details.filter(row => row.id === change.id)
  if (matches.length !== 1) return undefined
  const detail = matches[0]!
  const ids = (values: readonly string[]) => values.every(id => typeof id === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(id)) && new Set(values).size === values.length
    ? [...values] : null
  const declared = ids(detail.declaredScreens)
  const reviewed = source.reviewedScreens && ids(source.reviewedScreens.filter(row => row.integration === change.id).map(row => row.id))
  const workflowFolder = typeof detail.workflowFolder === 'boolean' ? detail.workflowFolder : null
  if (change.previous === change.running) return { screens: [], workflows: [], workflowFolder }
  // Resuming can expose declarations, but a previously paused workflow handler's availability cannot be attested.
  if (change.running) return { screens: declared, workflows: null, workflowFolder }
  // Active integrations register their manifest, including bundled screens that have no iframe review.
  const screens = declared && (reviewed === undefined || reviewed && reviewed.every(id => declared.includes(id))) ? declared : null
  const prefix = `${change.id}/`
  const admitted = source.workflowRows?.flatMap(row => {
    if (!row || typeof row !== 'object') return []
    const workflow = row as { id?: unknown; integration?: unknown; enabled?: unknown }
    return workflow.integration === change.id && workflow.enabled === true && typeof workflow.id === 'string' && workflow.id.startsWith(prefix)
      && /^[a-z0-9][a-z0-9._-]{0,79}$/.test(workflow.id.slice(prefix.length)) ? [workflow.id] : []
  })
  const workflows = admitted && new Set(admitted).size === admitted.length ? admitted : null
  return { screens, workflows, workflowFolder }
}

interface IntegrationControlOptions {
  /** Only a live, connected owner of this canonical home has a seat. */
  capture: () => IntegrationControlSeat | null
  /** Must run the guard inside the serialized IntegrationHost transition, before any effect and before committing after async work. */
  setRunning: (id: string, running: boolean, guard: () => void) => Promise<unknown>
  /** Trusted host-only dialog. Never return an answer from a command/agent or client-supplied payload. */
  confirm: (change: IntegrationControlChange, signal: AbortSignal) => Promise<boolean>
  /** Absolute lifetime of a request's permission, including time waiting in the owner queue. */
  confirmationTimeoutMs?: number
}

/** A request is not authority: the only decision comes through a distinct native user interaction. */
export class IntegrationControl {
  private open = false
  private readonly options: IntegrationControlOptions
  constructor(options: IntegrationControlOptions) { this.options = options }

  async run(request: IntegrationControlRequest, home: string, signal: AbortSignal, admittedEpoch: string): Promise<IntegrationControlResult> {
    const { id, running, preview } = request
    if (!isIntegrationControlRequest(request)) return controlFailure('invalid')
    // Native Browser has its own setting and must never be controlled by this surface.
    if (id === 'browser') return controlFailure('forbidden')
    const seat = this.options.capture()
    if (!seat || seat.home !== home || seat.epoch !== admittedEpoch) return controlFailure('stale')
    if (signal.aborted) return controlFailure('cancelled')
    const entry = seat.catalog.find(row => row.id === id)
    if (!entry) return controlFailure('invalid')
    const change = { id, running, previous: entry.running }
    const success: IntegrationControlResult = { ok: true, home, preview, ...change }
    if (preview) {
      const impact = previewImpact(seat, change)
      return impact ? { ...success, impact } : success
    }
    if (this.open) return controlFailure('busy')
    const captured = (expected: boolean) => {
      const current = this.options.capture()
      return current?.home === home && current.epoch === seat.epoch && current.catalog.find(row => row.id === id)?.running === expected
    }
    if (entry.running === running) return captured(running) ? success : controlFailure('stale')
    signal = AbortSignal.any([signal, AbortSignal.timeout(this.options.confirmationTimeoutMs ?? 60_000)])
    let rejected: IntegrationControlError | undefined
    const guard = () => {
      if (signal.aborted) rejected = 'cancelled'
      else if (!captured(change.previous)) rejected = 'stale'
      else return
      throw Error('Integration control is no longer current.')
    }
    this.open = true
    try {
      let accepted: boolean
      try { accepted = await this.options.confirm(change, signal) } catch { return controlFailure(signal.aborted ? 'cancelled' : 'unavailable') }
      if (!accepted || signal.aborted) return controlFailure('cancelled')
      try {
        guard()
        await this.options.setRunning(id, running, guard)
      } catch { return controlFailure(rejected ?? 'unconfirmed') }
      // A lost connection or owner change after the effect means the receipt is unknown, not retryable.
      return !signal.aborted && captured(running) ? success : controlFailure('unconfirmed')
    } finally { this.open = false }
  }
}

// The script is constant; the caller chooses neither its source nor the button names. Only the exact installed id
// and a fixed state description are passed as positional argv, never interpolated into AppleScript or shell code.
const SCRIPT = `on run argv
  set chosen to display dialog (item 1 of argv) with title "Hobkin — Integration change" buttons {"Cancel", "Approve"} default button "Cancel" cancel button "Cancel" with icon caution giving up after 60
  if gave up of chosen then return "Cancelled"
  return button returned of chosen
end run`

/** The Mac's own dialog, like the existing native folder picker. Headless/non-Mac hosts must not use this. */
export function confirmIntegrationChange(change: IntegrationControlChange, signal: AbortSignal): Promise<boolean> {
  if (process.platform !== 'darwin' || signal.aborted) return Promise.resolve(false)
  const prompt = `${change.running ? 'Enable' : 'Disable'} installed integration “${change.id}”?\n\n${change.running ? 'This starts its code in Hobkin.' : 'This stops its code in Hobkin.'}\n\nChoose Approve only if you intend this exact change.`
  return new Promise((resolve, reject) => {
    execFile('/usr/bin/osascript', ['-e', SCRIPT, '--', prompt], { signal, timeout: 62_000, maxBuffer: 1024 }, (error, stdout, stderr) => {
      if (signal.aborted) return resolve(false)
      if (error) {
        if (error.code === 1 && /-128/.test(stderr)) return resolve(false)
        return reject(Error('The native confirmation could not be shown.'))
      }
      resolve(stdout.trim() === 'Approve')
    })
  })
}
