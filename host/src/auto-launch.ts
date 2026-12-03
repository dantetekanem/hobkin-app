import { mkdtempSync, realpathSync } from 'node:fs'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { classifyFirstPrompt } from 'hobkin/src/cli/auto-route.mjs'
import type { HobkinApplication } from 'hobkin/src/cli/application.mjs'
import { availableWorkspace } from 'hobkin/src/cli/pool/chat.mjs'
import { listMachines } from 'hobkin/src/cli/pool/machines.mjs'
import { fingerprint } from 'hobkin/src/cli/pool/profile-wire.mjs'
import { projectOf, resolveRevision } from 'hobkin/src/cli/pool/source.mjs'
import { readProjects } from 'hobkin/src/cli/work/store.mjs'
import type { TierId } from '#shared/tiers/tiers.ts'
import { poolTargetOf } from '#shared/protocol/pool.ts'
import { autoRouteHandler, type RouteWorker } from './auto-route.ts'
import { Unavailable, type HostHandlers } from './commands.ts'

/** Only project names go to Fast. Paths and worker credentials never leave the runtime catalog. */
function projects(root: string) {
  return readProjects(root).flatMap(({ slug, name, path, state }) => {
    if (state === 'dropped' || !path || !isAbsolute(path)) return []
    try { return [{ id: slug, label: name || slug, path: realpathSync(path) }] }
    catch { return [] }
  })
}

function workers(root: string): RouteWorker[] {
  return listMachines(root).flatMap(row => {
    const pairing = poolTargetOf(row)
    if (!pairing || row.revokedAt) return []
    const slots = row.facts?.slots
    const limit = typeof slots === 'number' ? Math.min(slots, row.slots) : 0
    return [{ ...pairing, endpointId: fingerprint(row.link), projects: row.projects ?? [],
      capabilities: Array.isArray(row.facts?.capabilities) ? row.facts.capabilities.filter((c): c is string => typeof c === 'string') : [],
      ready: row.reachable === true && limit > 0, free: Math.max(0, limit - row.occupied) }]
  })
}

export function autoLaunchHandlers(app: () => HobkinApplication, enabled: boolean, tierOnClaude: (tier: TierId) => boolean): Pick<HostHandlers, 'hobkin.auto'> {
  return { 'hobkin.auto': autoRouteHandler({
    seat: () => {
      if (!enabled) throw new Unavailable('Auto needs the live Hobkin window. Use Manual here.')
      const current = app()
      if (!current.hobkins) throw new Unavailable('This host cannot start a durable chat. Reopen the updated app.')
      return { root: current.runtime.directory, home: homedir(), app: current.hobkins }
    },
    classify: classifyFirstPrompt,
    checkTier: tier => {
      if (tierOnClaude(tier)) throw new Unavailable(`The ${tier} tier uses Claude Code. Auto uses Pi tiers; choose Manual to use Claude Code.`)
    },
    projects, workers, existing: availableWorkspace,
    head: path => {
      try {
        const project = projectOf(path)
        return project.git && project.key === path ? resolveRevision(path, 'HEAD') : null
      } catch { return null }
    },
    // A new standalone task has no checkout. Never put its files in Home or Hobkin's private data folder.
    scratch: () => mkdtempSync(join(tmpdir(), 'hobkin-workspace-')),
  }) }
}
