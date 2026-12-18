import { readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

type ExtensionPaths = (cwd: string) => Promise<string[]>
type Manifest = { name?: unknown; pi?: { extensions?: unknown } } | 'invalid'

function packageInfo(folder: string, cache: Map<string, Manifest | null>): Manifest | null {
  if (cache.has(folder)) return cache.get(folder)!
  const manifest = resolve(folder, 'package.json')
  try {
    const info = statSync(manifest)
    if (!info.isFile() || info.size > 128 * 1024) {
      cache.set(folder, 'invalid')
      return 'invalid'
    }
    const pkg = JSON.parse(readFileSync(manifest, 'utf8')) as { name?: unknown; pi?: { extensions?: unknown } }
    if (!pkg || typeof pkg !== 'object') {
      cache.set(folder, 'invalid')
      return 'invalid'
    }
    cache.set(folder, pkg)
    return pkg
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      cache.set(folder, null)
      return null
    }
    cache.set(folder, 'invalid')
    return 'invalid'
  }
}

function packageOwningTeamsEntry(entry: string, cache: Map<string, Manifest | null>): string | undefined {
  if (!isAbsolute(entry)) return undefined
  const file = realpathSync(entry)
  for (let folder = dirname(file), depth = 0; depth < 8 && dirname(folder) !== folder; folder = dirname(folder), depth++) {
    const pkg = packageInfo(folder, cache)
    if (pkg === null) continue
    if (pkg === 'invalid' || pkg.name !== 'pi-extended-teams' || !Array.isArray(pkg.pi?.extensions)) return undefined
    return pkg.pi.extensions.some(path => typeof path === 'string' && resolve(folder, path) === file) ? folder : undefined
  }
}

/** Resolve the same enabled entries a standard Pi-led job loads, without loading them or installing packages. */
export async function selectedTeamsSlotPackage(cwd: string, paths?: ExtensionPaths): Promise<string | undefined> {
  try {
    const selected = await (paths ?? (await import('hobkin/src/cli/pi-extensions.mjs')).extensionPaths)(cwd)
    const cache = new Map<string, Manifest | null>()
    const roots = new Set(selected.flatMap(entry => {
      try { return packageOwningTeamsEntry(entry, cache) ?? [] } catch { return [] }
    }))
    return roots.size === 1 ? roots.values().next().value : undefined
  } catch {
    return undefined
  }
}
