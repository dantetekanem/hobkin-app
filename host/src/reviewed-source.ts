import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { constants, closeSync, existsSync, fstatSync, lstatSync, mkdirSync, mkdtempSync, openSync, readSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { isBuiltin, registerHooks } from 'node:module'
import { pathToFileURL } from 'node:url'
import { tmpdir } from 'node:os'
import { basename, isAbsolute, join } from 'node:path'
import { REPOSITORY_ROOT } from './home.ts'

// The desktop filesystem may be case-insensitive; don't let an alternate spelling become a dependency tree.
export const omittedFromReview = (name: string) => name.startsWith('.') || name.toLowerCase() === 'node_modules'

/** Hash the tree in a stable order. When loading, write exactly the bytes hashed to a fresh private folder. */
export function reviewedDigest(folder: string, copy?: string): string {
  const hash = createHash('sha256')
  let remaining = 64 * 1024 * 1024
  let entries = 0
  const visit = (source: string, path: string) => {
    if (++entries > 8192) throw Error('Integration exceeds the entry limit.')
    const stat = lstatSync(source)
    const target = copy && join(copy, path)
    if (stat.isDirectory()) {
      hash.update(JSON.stringify(['dir', path]))
      if (target) mkdirSync(target)
      for (const name of readdirSync(source).sort()) {
        if (!omittedFromReview(name)) visit(join(source, name), join(path, name))
      }
    } else {
      if (!stat.isFile()) throw Error('Links and special files cannot be registered.')
      const fd = openSync(source, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
      try {
        const file = fstatSync(fd)
        if (!file.isFile()) throw Error('Expected a regular file.')
        if (file.size > remaining) throw Error('Integration exceeds the 64 MiB size limit.')
        remaining -= file.size
        const bytes = Buffer.allocUnsafe(file.size)
        for (let offset = 0; offset < bytes.length;) {
          const count = readSync(fd, bytes, offset, bytes.length - offset, null)
          if (!count) throw Error('File changed while reading it.')
          offset += count
        }
        if (fstatSync(fd).size !== bytes.length) throw Error('File changed while reading it.')
        hash.update(JSON.stringify(['file', path, bytes.length])).update(bytes)
        if (target) writeFileSync(target, bytes, { flag: 'wx', mode: 0o600 })
      } finally { closeSync(fd) }
    }
  }
  visit(folder, '')
  return hash.digest('hex')
}

// This is dependency resolution, not a sandbox. Reviewed code has the host's OS permissions.
function resolveFromCopy(copy: string) {
  const prefix = pathToFileURL(realpathSync(copy) + '/').href
  return registerHooks({ resolve(name, context, next) {
    if (!context.parentURL?.startsWith(prefix) || isBuiltin(name)) return next(name, context)
    if (name.startsWith('./') || name.startsWith('../')) {
      const resolved = next(name, context)
      if (resolved.url.startsWith(prefix)) return resolved
    } else if (name.startsWith('#shared/') || name.startsWith('#host/')) {
      return next(name, { ...context, parentURL: import.meta.url })
    } else {
      const pkg = name.match(/^((?:@[\w.-]+\/)?[\w-][\w.-]*)(?:\/|$)/)?.[1]
      if (pkg && existsSync(join(REPOSITORY_ROOT, 'node_modules', pkg))) return next(name, { ...context, parentURL: import.meta.url })
    }
    throw Error(`Unsupported import from a reviewed folder: ${name}`)
  } })
}

export interface ReviewedFolder { drops: string; screens: boolean; close(): void }

/** An owner preference, not a project file. No app command can write it or approve new bytes. */
function macReviewedIntegrations(): string | undefined {
  try {
    return execFileSync('/usr/bin/defaults', ['read', 'dev.hobkin.client', 'ReviewedIntegrations'], {
      encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 1000, maxBuffer: 256 * 1024,
    }).trim()
  } catch {
    return undefined
  }
}

export function reviewedAtLaunch(realMacDesktop: boolean, supplied: string | undefined, saved = macReviewedIntegrations): string | undefined {
  return supplied ?? (realMacDesktop ? saved() : undefined)
}

/** The setting is supplied by the owner at launch, not read from a project or written by an agent command. */
export function reviewedFolders(setting: string, reserved: Set<string>, log: (line: string) => void): ReviewedFolder[] {
  let entries: unknown
  try { entries = JSON.parse(setting) } catch { /* handled as a malformed setting below */ }
  if (!Array.isArray(entries)) {
    log('HOBKIN_REVIEWED_INTEGRATIONS must be a JSON array; no external integrations loaded.')
    return []
  }
  const result: ReviewedFolder[] = []
  for (const entry of entries) {
    let scratch: string | undefined
    try {
      if (typeof entry?.folder !== 'string' || !isAbsolute(entry.folder) || typeof entry.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(entry.sha256)) throw Error('Expected an absolute folder and its reviewed sha256.')
      const id = basename(entry.folder)
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(id) || reserved.has(id)) throw Error(`Invalid or already used integration id: ${id}`)
      scratch = mkdtempSync(join(tmpdir(), 'hobkin-reviewed-'))
      const drops = join(scratch, 'integrations')
      mkdirSync(drops)
      const copy = join(drops, id)
      if (reviewedDigest(entry.folder, copy) !== entry.sha256) throw Error(`${id} changed. Review a fresh copy before registering it again.`)
      if (existsSync(join(copy, 'window.tsx')) && entry.screens !== true) throw Error(`${id} has a window part; explicitly register its reviewed screens.`)
      writeFileSync(join(scratch, 'package.json'), '{"type":"module"}')
      const hooks = resolveFromCopy(copy)
      const root = scratch
      result.push({
        drops, screens: entry.screens === true,
        close() {
          hooks.deregister()
          rmSync(root, { recursive: true, force: true })
        },
      })
      reserved.add(id)
    } catch (error) {
      if (scratch) rmSync(scratch, { recursive: true, force: true })
      log(`External integration left out: ${error instanceof Error ? error.message : String(error)}`)
    }
  }
  return result
}
