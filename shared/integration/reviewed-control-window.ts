import type { ReviewedControlDescriptor } from './manifest.ts'
import { isNavigationControl, reviewedControlsInvitation, type ReviewedControlAttestation, type ReviewedControlsFromDocument } from './reviewed-controls.ts'

interface ReviewedControlConsent {
  descriptors: readonly ReviewedControlDescriptor[]
  /** Integration-owned, finite control state; no DOM scraping or private values. */
  state: () => readonly ReviewedControlAttestation[]
  /** Optional local screen navigation only; absence is read-only. Return true to attest the local choice. */
  navigation?: Readonly<Record<string, () => boolean>>
}

/** Opt-in for a reviewed iframe document. A new document must call this itself, and receive a new port.
 * The integration supplies local navigation handlers deliberately, never a generic event/command dispatcher.
 */
export function consentToReviewedControls(consent: ReviewedControlConsent, own: Window = window): { publish: () => void; dispose: () => void } {
  let port: MessagePort | undefined
  const descriptors = new Map(consent.descriptors.map(row => [row.id, row]))
  const handlerFor = (id: string) => consent.navigation && Object.hasOwn(consent.navigation, id) ? consent.navigation[id] : undefined
  const attestation = () => consent.state().flatMap<ReviewedControlAttestation>(row => {
    const descriptor = descriptors.get(row.id)
    if (!descriptor) return []
    if (!isNavigationControl(descriptor)) return [{ id: row.id, state: 'human-only' as const }]
    const handler = handlerFor(row.id)
    const state = row.state === 'available' && typeof handler !== 'function' ? 'disabled' : row.state
    return state === 'available' || state === 'disabled' || state === 'selected' ? [{ id: row.id, state }] : []
  })
  const send = (message: ReviewedControlsFromDocument) => port?.postMessage(message)
  const publish = () => send({ type: 'state', controls: attestation() })
  const close = () => {
    if (!port) return
    port.onmessage = null
    port.close()
    port = undefined
  }
  const invite = (event: MessageEvent) => {
    if (own.parent === own || event.source !== own.parent || event.data?.type !== reviewedControlsInvitation || event.ports.length !== 1 || port) return
    const channel = event.ports[0]!
    port = channel
    channel.onmessage = ({ data }) => {
      if (port !== channel || typeof data !== 'object' || data === null || Object.keys(data).length !== 3 || data.type !== 'choose' || typeof data.id !== 'string' || typeof data.ref !== 'string') return
      const descriptor = descriptors.get(data.id)
      const handler = handlerFor(data.id)
      let accepted = false
      if (descriptor && isNavigationControl(descriptor) && typeof handler === 'function' && attestation().some(row => row.id === data.id && row.state === 'available')) {
        try { accepted = handler() === true } catch { /* a failed local handler never acknowledges */ }
      }
      if (port !== channel) return
      publish()
      send({ type: 'ack', ref: data.ref, accepted })
    }
    publish()
  }
  const dispose = () => {
    own.removeEventListener('message', invite)
    own.removeEventListener('pagehide', dispose)
    close()
  }
  own.addEventListener('message', invite)
  own.addEventListener('pagehide', dispose)
  return { publish, dispose }
}
