/**
 * Places an agent's browser must never open: Hobkin's own development window and local browser control ports.
 * A place is a host and a port, such as `127.0.0.1:5187`.
 */

export const HOBKIN_WINDOW_PLACES: readonly string[] = [
  '127.0.0.1:5187',
  'localhost:5187',
  '[::1]:5187',
  '127.0.0.1:4848',
  'localhost:4848',
  '[::1]:4848',
]

export const OWN_WINDOW_REFUSAL = "That address is Hobkin's own window; an agent's browser does not open it."

const THIS_COMPUTER = 'this-computer'
const DEFAULT_PORTS: Readonly<Record<string, string>> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' }
const THIS_COMPUTER_NAMES = /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[::\]|\[::ffff:7f00:1\])$/
/** Host-minted keyed canvas routes that remain openable on the dynamic host server port. */
const HOST_CANVAS_PATH = /^\/canvas(?:-(?:page|file))?\/[0-9a-f]{32}(?:\/|$)/
const activeHostPorts = new Set<string>()

const hostOf = (hostname: string): string => {
  const name = hostname.toLowerCase().replace(/\.$/, '')
  return THIS_COMPUTER_NAMES.test(name) ? THIS_COMPUTER : name
}

function placeNamed(place: string): string {
  const at = place.lastIndexOf(':')
  return `${hostOf(place.slice(0, at))}:${place.slice(at + 1)}`
}

function placeOf(address: string): string | null {
  let url: URL
  try {
    url = new URL(address)
  } catch {
    return null
  }

  const port = url.port || DEFAULT_PORTS[url.protocol]
  if (!port) return null
  return `${hostOf(url.hostname)}:${port}`
}

/** Registers a live Hobkin host server port so agent browsers refuse it except for host-minted `/canvas-*` URLs. */
export function registerHostServerPort(port: number): () => void {
  if (!Number.isInteger(port) || port <= 0 || port > 65535) return () => {}
  const key = `${THIS_COMPUTER}:${port}`
  activeHostPorts.add(key)
  return () => {
    activeHostPorts.delete(key)
  }
}

/** Whether `address` points at a host-minted keyed canvas URL (`/canvas/<key>`, `/canvas-page/<key>`, or `/canvas-file/<key>/...`). */
export function isHostCanvasUrl(address: string): boolean {
  try {
    const url = new URL(address)
    return HOST_CANVAS_PATH.test(url.pathname)
  } catch {
    return false
  }
}

/** Whether an address is on one of the refused places, or on a dynamic Hobkin host server port (except host-minted `/canvas-*` URLs). */
export function isRefusedPlace(address: string | null, places: readonly string[], hostPort?: number | null): boolean {
  if (!address) return false

  const place = placeOf(address)
  if (place === null) return false

  if (places.length && places.some((refused) => placeNamed(refused) === place)) return true

  const dynamicPortPlace = typeof hostPort === 'number' && Number.isInteger(hostPort) && hostPort > 0 && hostPort <= 65535
    ? `${THIS_COMPUTER}:${hostPort}`
    : null
  if (dynamicPortPlace && place === dynamicPortPlace) {
    return !isHostCanvasUrl(address)
  }
  if (places.length && activeHostPorts.has(place)) {
    return !isHostCanvasUrl(address)
  }
  return false
}
