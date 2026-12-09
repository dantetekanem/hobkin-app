/** A native report/agent control binds its actual local handler, not a synthetic DOM click. */
export interface NativeDestination {
  kind: 'report' | 'agent'
  id: string
  open: (origin: HTMLElement) => void
}
const destinations = new WeakMap<Element, NativeDestination>()
export function bindNativeDestination(node: Element, destination: NativeDestination): void {
  destinations.set(node, destination)
}
export const nativeDestination = (node: Element) => destinations.get(node)
