import type { ReviewedControlDescriptor } from '#shared/integration/manifest.ts'
import { isNavigationControl, type ReviewedControl, type ReviewedControlReceipt, type ReviewedControlState, type ReviewedControlView } from '#shared/integration/reviewed-controls.ts'

const empty = (id: string, screen: string, status: ReviewedControlView['status']): ReviewedControlView => ({ id, screen, status, controls: [] })

/** Accept only the closed protocol; no dynamic text, attributes, values, or undeclared IDs enter a view. */
function exact(value: unknown, keys: readonly string[]): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key))
}

export class ReviewedFrameControls {
  private readonly refs = new Map<string, string>()
  private states: ReadonlyMap<string, ReviewedControlState> | undefined
  private port: MessagePort | undefined
  private pending: { ref: string; finish: (accepted: boolean) => void } | undefined
  private epoch = 0
  private readonly id: string
  private readonly screen: string
  private readonly descriptors: readonly ReviewedControlDescriptor[]

  constructor(id: string, screen: string, descriptors: readonly ReviewedControlDescriptor[]) {
    this.id = id
    this.screen = screen
    this.descriptors = descriptors
  }

  /** Called on every load. The old port cannot speak for a replacement document, even at the same URL. */
  connect(port: MessagePort): void {
    this.disconnect()
    this.port = port
    port.onmessage = event => {
      if (this.port === port) this.receive(event.data)
    }
    port.onmessageerror = () => {
      if (this.port === port) this.disconnect()
    }
  }

  disconnect(): void {
    const port = this.port
    this.port = undefined
    if (port) {
      port.onmessage = null
      port.onmessageerror = null
      port.close()
    }
    this.states = undefined
    this.invalidate()
  }

  /** Loss of the outer observation revokes every ref and any outstanding acknowledgement. */
  invalidate(): void {
    this.epoch++
    this.refs.clear()
    this.pending?.finish(false)
  }

  private receive(data: unknown): void {
    if (typeof data === 'object' && data !== null && 'type' in data && data.type === 'state') {
      this.refs.clear()
      this.states = undefined
      if (!('controls' in data) || !exact(data, ['type', 'controls']) || !Array.isArray(data.controls)) return
      const states = new Map<string, ReviewedControlState>()
      if (data.controls.length > this.descriptors.length) return
      for (const row of data.controls) {
        if (!exact(row, ['id', 'state']) || typeof row.id !== 'string' || states.has(row.id)) return
        const descriptor = this.descriptors.find(control => control.id === row.id)
        if (!descriptor) return
        if (!isNavigationControl(descriptor)) {
          if (row.state !== 'human-only') return
          states.set(row.id, 'human-only')
        } else {
          if (row.state !== 'available' && row.state !== 'disabled' && row.state !== 'selected') return
          states.set(row.id, row.state)
        }
      }
      this.states = states
    } else if (exact(data, ['type', 'ref', 'accepted']) && data.type === 'ack' && typeof data.accepted === 'boolean' && typeof data.ref === 'string') {
      if (this.pending?.ref === data.ref) this.pending.finish(data.accepted)
    }
  }

  private view(current: () => boolean, issueRefs: boolean): ReviewedControlView {
    if (!this.descriptors.length) return empty(this.id, this.screen, 'not-opted-in')
    if (!current() || !this.port || !this.states) return empty(this.id, this.screen, 'not-observed')
    const controls: ReviewedControl[] = []
    for (const descriptor of this.descriptors) {
      const state = this.states.get(descriptor.id)
      if (!state) continue
      const row: ReviewedControl = { id: descriptor.id, label: descriptor.label, role: descriptor.role, state }
      if (issueRefs && !this.pending && isNavigationControl(descriptor) && state === 'available') {
        const ref = `reviewed:${crypto.randomUUID()}`
        this.refs.set(ref, descriptor.id)
        row.ref = ref
      }
      controls.push(row)
    }
    return { id: this.id, screen: this.screen, status: 'observed', controls }
  }

  inspect(current: () => boolean): ReviewedControlView {
    this.refs.clear()
    return this.view(current, true)
  }

  async choose(ref: string, current: () => boolean): Promise<ReviewedControlReceipt> {
    const id = this.refs.get(ref)
    this.refs.clear()
    const port = this.port
    if (!current() || !port || !this.states) return { status: 'unavailable', view: this.view(current, false) }
    if (!id || this.states.get(id) !== 'available' || this.pending || !this.descriptors.some(control => control.id === id && isNavigationControl(control))) {
      return { status: 'refused', view: this.view(current, false) }
    }
    const epoch = this.epoch
    const accepted = await new Promise<boolean>(resolve => {
      const finish = (result: boolean) => {
        clearTimeout(timer)
        this.pending = undefined
        resolve(result)
      }
      const timer = setTimeout(() => finish(false), 1200)
      this.pending = { ref, finish }
      try {
        // Send exactly one admitted navigation identifier, never a value or an arbitrary action.
        port.postMessage({ type: 'choose', id, ref })
      } catch {
        finish(false)
      }
    })
    const stillCurrent = current() && this.port === port && this.epoch === epoch && this.states !== undefined
    return {
      status: !stillCurrent ? 'unavailable' : accepted ? 'acknowledged' : 'refused',
      view: stillCurrent ? this.view(current, false) : empty(this.id, this.screen, 'not-observed'),
    }
  }
}
