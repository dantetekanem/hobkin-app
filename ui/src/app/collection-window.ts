import type { ComponentType } from 'react'
import { isCollectionAction, type CollectionDestination, type OpenCollectionAction } from '#shared/protocol/ui-drive-collection.ts'
import { hostStore } from '@/lib/host/client.ts'
import { integrationDestination, mountedIntegrationContent } from './integration-window.ts'
import type { UiDriveObservation } from './ui-drive.ts'
import { useView } from './view-store.ts'

type Usable = (node: Element | null | undefined) => boolean
interface CollectionBinding {
  component: ComponentType
  /** Check both current component state and drawn controls. Never dispatch a row or host command. */
  inspect(target: CollectionDestination, usable: Usable): 'selected' | 'different' | 'unavailable'
  /** Synchronously change only the page's local tab, filter and order. Do not enqueue delayed navigation. */
  select(target: CollectionDestination): void
}
const bindings = new WeakMap<HTMLElement, CollectionBinding>()

/** Layout-commit registration by the bundled renderer. DOM markers alone never confer authority. */
export function commitBundledCollection(root: HTMLElement, binding: CollectionBinding): () => void {
  bindings.set(root, binding)
  return () => { if (bindings.get(root) === binding) bindings.delete(root) }
}

export type CollectionStep = (observed: UiDriveObservation) => 'waiting' | 'unavailable' | 'selected'
const marker = '[data-bundled-collection-root]'

/** Open the normal integration route. Only a mounted component can choose a filter or attest arrival. */
export function openMountedCollection(action: OpenCollectionAction, before: UiDriveObservation, usable: Usable, mayAct: () => boolean): CollectionStep | undefined {
  if (!isCollectionAction(action) || !mayAct() || !before.owner || !usable(before.owner as HTMLElement)) return
  const { integration, screen, collection, project, order } = action
  const destination = { integration, screen, collection, project, order }
  const target = integrationDestination(integration, screen)
  if (!target || target.reviewedUrl) return
  const {epoch, home, owner: hostOwner} = hostStore.getState()
  const current = () => {
    const host = hostStore.getState()
    return host.epoch === epoch && host.home === home && host.owner === hostOwner && integrationDestination(integration, screen) === target && mayAct()
  }
  let owner = before.routeKey === screen ? before.owner : null
  let root: HTMLElement | undefined, applied: CollectionBinding | undefined
  if (!current()) return
  if (useView.getState().screen !== screen) useView.getState().openPartScreen(screen)
  return observed => {
    if (!current() || !observed.visible || observed.overlay || observed.overlayStack?.length || observed.surface || useView.getState().screen !== screen) return 'unavailable'
    if (observed.routeKey !== screen || !observed.owner) return owner ? 'unavailable' : 'waiting'
    if ((owner && observed.owner !== owner) || observed.screen !== 'integration-screen' || mountedIntegrationContent.get(observed.owner) !== target) return 'unavailable'
    owner = observed.owner
    const nodes = (owner as HTMLElement).querySelectorAll<HTMLElement>(marker)
    if (nodes.length !== 1 || (root && nodes[0] !== root)) return 'unavailable'
    const committedRoot = nodes[0]!
    root = committedRoot
    const binding = bindings.get(root)
    if (!binding || binding.component !== target.component) return 'unavailable'
    // Canvas slides the entering section over its grid cell. Do not test offscreen buttons or
    // act on the outgoing section during that travel. A covered stationary page still fails.
    if (!applied && before.routeKey !== screen) {
      const section = (owner as HTMLElement).closest('[data-canvas-screen]')
      const surface = section?.closest('[data-canvas-surface]')
      if (surface && section) {
        const frame = surface.getBoundingClientRect(), incoming = section.getBoundingClientRect()
        if (Math.abs(incoming.left - frame.left) > 1 || Math.abs(incoming.top - frame.top) > 1) return 'waiting'
      }
    }
    if (!usable(root)) return 'unavailable'
    if (applied === binding) return 'waiting' // The setter's old closure is never its own acknowledgment.
    const selection = binding.inspect(destination, node => !!node && committedRoot.contains(node) && usable(node))
    if (!current() || bindings.get(root) !== binding) return 'unavailable'
    if (selection === 'unavailable') return 'unavailable'
    if (selection === 'selected') return 'selected'
    if (applied || selection !== 'different') return 'unavailable' // A superseding render wins; no retry.
    applied = binding
    binding.select(destination)
    return 'waiting'
  }
}
