import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/** Pi publishes these together. Never resolve a moving range while installing or inside the signed app. */
const agent = '@earendil-works/pi-coding-agent'
export const PI_FAMILY = [agent, '@earendil-works/pi-ai', '@earendil-works/pi-tui', '@earendil-works/chord', '@earendil-works/pi-durable']
type Manifest = { dependencies?: Record<string, string>; peerDependencies?: Record<string, string> }
type Lookup = (url: string, options: RequestInit) => Promise<Response>

/** Build input only. A misspelling must not silently change the installer being signed. */
export function bundlePi(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.HOBKIN_BUNDLE_PI
  if (value === undefined || value === '0') return false
  if (value === '1') return true
  throw Error('HOBKIN_BUNDLE_PI must be 0 (default) or 1 (bundle Pi).')
}

/** The outer builder also checks the exported commit's stage, including commits predating this choice. */
export function assertPiMode(manifest: unknown, expected: boolean): void {
  if (!manifest || typeof manifest !== 'object' || !('bundledPi' in manifest) || manifest.bundledPi !== expected) {
    throw Error(`Expected a stage ${expected ? 'with' : 'without'} bundled Pi.`)
  }
}

/** Only the throwaway installation project is reduced. The app keeps the original manifest and lockfile. */
export function runtimeInstallManifest(runtime: Manifest, bundledPi: boolean): Manifest {
  if (bundledPi) return runtime
  const peerDependencies = { ...runtime.peerDependencies }
  delete peerDependencies[agent]
  return { ...runtime, peerDependencies }
}

/** Applied to all entries, including nested node_modules, not just the runtime's direct dependencies. */
export function unexpectedPiArtifact(path: string): boolean {
  return /(?:^|\/)node_modules\/(?:@earendil-works\/(?:pi-coding-agent|pi-agent-core|pi-ai\/dist\/cli\.js)|\.bin\/pi(?:-ai)?)$/.test(path)
}

export async function checkBundledPi(runtime: Manifest, lookup: Lookup = fetch): Promise<string> {
  let latest: string
  try {
    const response = await lookup('https://registry.npmjs.org/@earendil-works%2fpi-coding-agent/latest', {
      redirect: 'error', signal: AbortSignal.timeout(10_000), cache: 'no-store',
    })
    if (!response.ok) throw Error(`npm returned HTTP ${response.status}`)
    const data = await response.json() as { name?: unknown; version?: unknown }
    if (data.name !== agent || typeof data.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(data.version)) throw Error('Unexpected npm metadata')
    latest = data.version
  } catch (cause) {
    throw Error('Could not verify the latest stable Pi version with npm. Check the connection and try again.', { cause })
  }
  const pins = { ...runtime.peerDependencies, ...runtime.dependencies }
  for (const name of PI_FAMILY) {
    if (pins[name] !== latest) {
      throw Error(`${name} is ${pins[name] ?? 'not pinned'}; npm latest is ${latest}. Update the Pi family in packages/hobkin/package.json and bun.lock, then commit before packaging.`)
    }
  }
  return latest
}

export async function verifyPiForBuild(source: string) {
  const runtime = JSON.parse(readFileSync(join(source, 'packages/hobkin/package.json'), 'utf8')) as Manifest
  const latest = await checkBundledPi(runtime)
  console.log(`Pinned Pi ${latest} matches npm latest.`)
}

if (import.meta.main) await verifyPiForBuild(fileURLToPath(new URL('../../', import.meta.url)))
