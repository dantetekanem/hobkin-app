import { readFileSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, resolve } from 'node:path'

type ExtensionPaths = (cwd: string) => Promise<string[]>

function packageOwningTeamsEntry(entry: string): string | undefined {
  if (!isAbsolute(entry)) return undefined
  const file = realpathSync(entry)
  for (let folder = dirname(file), depth = 0; depth < 8 && dirname(folder) !== folder; folder = dirname(folder), depth++) {
    const manifest = resolve(folder, 'package.json')
    try {
      const info = statSync(manifest)
      if (!info.isFile() || info.size > 128 * 1024) return undefined
      const pkg: { name?: unknown; pi?: { extensions?: unknown } } = JSON.parse(readFileSync(manifest, 'utf8'))
      if (pkg.name !== 'pi-extended-teams' || !Array.isArray(pkg.pi?.extensions)) return undefined
      return pkg.pi.extensions.some(path => typeof path === 'string' && resolve(folder, path) === file) ? folder : undefined
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') return undefined
    }
  }
}

/** Resolve the same enabled entries a standard Pi-led job loads, without loading them or installing packages. */
export async function selectedTeamsSlotPackage(cwd: string, paths?: ExtensionPaths): Promise<string | undefined> {
  try {
    const selected = await (paths ?? (await import('hobkin/src/cli/pi-extensions.mjs')).extensionPaths)(cwd)
    const roots = new Set(selected.flatMap(entry => {
      try { return packageOwningTeamsEntry(entry) ?? [] } catch { return [] }
    }))
    return roots.size === 1 ? roots.values().next().value : undefined
  } catch {
    return undefined
  }
}
