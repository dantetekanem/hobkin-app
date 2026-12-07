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

export const OWN_WINDOW_REFUSAL = "That address is hobkin's own window; an agent's browser does not open it."

const THIS_COMPUTER = 'this-computer'
const DEFAULT_PORTS: Readonly<Record<string, string>> = { 'http:': '80', 'https:': '443', 'ws:': '80', 'wss:': '443' }
const THIS_COMPUTER_NAMES = /^(localhost|.*\.localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1\]|\[::\]|\[::ffff:7f00:1\])$/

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

/** Whether an address is on one of the refused places, however this computer is spelled in it. */
export function isRefusedPlace(address: string | null, places: readonly string[]): boolean {
  if (!address || !places.length) return false

  const place = placeOf(address)
  return place !== null && places.some((refused) => placeNamed(refused) === place)
}
