import type { ReviewedControlDescriptor } from './manifest.ts'

export type ReviewedControlState = 'available' | 'disabled' | 'selected' | 'human-only'
export type ReviewedControl = ReviewedControlDescriptor & { state: ReviewedControlState; ref?: string }

/** Membership and mount are app observations; state and acknowledgement are integration attestations. */
export interface ReviewedControlView {
  id: string
  screen: string
  status: 'not-opted-in' | 'not-observed' | 'observed'
  controls: readonly ReviewedControl[]
}

export interface ReviewedControlReceipt {
  status: 'acknowledged' | 'refused' | 'unavailable'
  view: ReviewedControlView
}

/** A closed universe: any unrecognized declaration is human-only, never a dispatched operation. */
export const isNavigationControl = (control: ReviewedControlDescriptor): boolean =>
  control.role === 'tab' || control.role === 'drilldown' || control.role === 'reveal' || control.role === 'cancel'

/** The app posts this one invitation on iframe load, transferring a document-scoped MessagePort.
 * No host credential, URL, screen private value or runtime command is part of this protocol. */
export const reviewedControlsInvitation = 'hobkin:reviewed-controls:v1'

export type ReviewedControlAttestation = { id: string; state: Exclude<ReviewedControlState, 'human-only'> | 'human-only' }
export type ReviewedControlsFromDocument =
  | { type: 'state'; controls: readonly ReviewedControlAttestation[] }
  | { type: 'ack'; ref: string; accepted: boolean }
export type ReviewedControlsToDocument = { type: 'choose'; id: string; ref: string }
