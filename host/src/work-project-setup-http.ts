import { createHash, timingSafeEqual } from 'node:crypto'
import { lstatSync, existsSync, realpathSync, readdirSync } from 'node:fs'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { homedir } from 'node:os'
import { basename, join } from 'node:path'
import { isProjectSetupRequest, type ProjectSetupRequest } from '../../packages/hobkin/src/cli/work/project-setup-contract.mjs'
import { readMode, readProjects, slugOf } from 'hobkin/src/cli/work/store.mjs'
import * as yoloRuntime from 'hobkin/src/cli/work/yolo.mjs'
import { findProjects } from './projects-folder.ts'
import { HOBKIN_NEW_PROJECT, lookAt, newProjectHandlers } from './work-new-project.ts'
import { HOBKIN_WORK, fateOf, putInWork, type Fate } from './setup-work.ts'
import type { WorkInspectSeat } from './work-inspect-http.ts'

const MAX_BODY = 128 * 1024
const MAX_RESPONSE = 2 * 1024 * 1024
const hash = (value: unknown) => createHash('sha256').update(JSON.stringify(value)).digest('hex')
const sameSeat = (a: WorkInspectSeat, b: WorkInspectSeat | null) => b !== null && a.home === b.home && a.dataRoot === b.dataRoot && a.epoch === b.epoch && a.app === b.app

/** Hash metadata only; the first commit can include untracked files. A changed path set (or replacement) invalidates consent. */
function directoryVersion(path: string, recurse = false) {
  const stamp = createHash('sha256')
  let count = 0
  function visit(file: string) {
    if (++count > 20_000) throw Error('The directory is too large to preview registration safely.')
    const info = lstatSync(file, { bigint: true })
    stamp.update(JSON.stringify([file, ...[info.dev, info.ino, info.mode, info.size, info.mtimeNs, info.ctimeNs].map(String)]))
    if (recurse && info.isDirectory()) for (const child of readdirSync(file).sort()) visit(join(file, child))
  }
  visit(path)
  return { version: stamp.digest('hex'), entries: count - 1 }
}

type StoredProject = ReturnType<typeof readProjects>[number]

interface ProjectLookupContext {
  records: StoredProject[]
  runtime: typeof HOBKIN_NEW_PROJECT
  home: string
  aliasByRealPath: Map<string, StoredProject>
}

function buildLookupContext(root: string, preloadedRecords?: StoredProject[]): ProjectLookupContext {
  const records = preloadedRecords ?? readProjects(root)
  const aliasByRealPath = new Map<string, StoredProject>()
  for (let i = 0; i < records.length; i++) {
    const row = records[i]!
    if (!row.path) continue
    try {
      const real = realpathSync(row.path)
      if (!aliasByRealPath.has(real)) aliasByRealPath.set(real, row)
    } catch {
      // Unreadable path cannot alias an existing folder.
    }
  }
  return {
    records,
    runtime: { ...HOBKIN_NEW_PROJECT, readProjects: () => records },
    home: homedir(),
    aliasByRealPath,
  }
}

// A real path can also be a stored project's name or remote in the legacy add grammar.
// Never let that shortcut take a different project. Resolve known aliases by identity, not by name.
function exactLook(root: string, typed: string, ctx?: ProjectLookupContext, preloadedLook?: ReturnType<typeof lookAt>) {
  const context = ctx ?? buildLookupContext(root)
  const look = preloadedLook ?? lookAt(root, typed, context.runtime, context.home)
  if (!look.folder) return look
  const folder = look.folder
  const canonical = folder === typed ? look : lookAt(root, folder, context.runtime, context.home)
  const alias = context.aliasByRealPath.get(folder)
  const aliasState = alias?.state
  const aliasKnown = alias ? { slug: alias.slug, name: alias.name ?? alias.slug, state: aliasState === 'chosen' || aliasState === 'skipped' || aliasState === 'dropped' ? aliasState : 'proposed' as const } : null
  const known = canonical.known ?? look.known ?? aliasKnown
  const folderLower = folder.toLowerCase()
  const accidental = context.records.find(row => row.path !== folder && (row.name?.toLowerCase() === folderLower || row.remote === folder || row.slug === folderLower))
  const accidentalPath = accidental && (accidental.path ?? (typeof accidental.remote === 'string' ? accidental.remote : accidental.slug))
  return { ...look, known, namesake: known ? null : canonical.namesake ?? look.namesake ?? accidentalPath ?? null }
}

function projectFate(
  root: string,
  path: string,
  ctx?: ProjectLookupContext,
  mode?: ReturnType<typeof readMode>,
  preloadedLook?: ReturnType<typeof lookAt>,
): Fate {
  const look = exactLook(root, path, ctx, preloadedLook)
  return fateOf({ known: look.known?.state ?? null, namesake: look.namesake, folder: look.found === 'folder', git: look.git }, mode ?? readMode(root))
}

/** Reads exactly the same child list as the native setup, including its cap, hidden-folder exclusions and order. */
function discover(root: string, path: string, preloadedMode?: ReturnType<typeof readMode>, preloadedRecords?: StoredProject[]) {
  const found = findProjects(path)
  const ctx = buildLookupContext(root, preloadedRecords)
  const mode = preloadedMode ?? readMode(root)
  return {
    ...found,
    projects: found.projects.map(project => {
      const look = lookAt(root, project.path, ctx.runtime, ctx.home)
      const resolved = look.folder
      // A symbolic link is not an independent checkout. Report its real target and collisions under its actual name.
      const fate = projectFate(root, resolved ?? project.path, ctx, mode, resolved && resolved !== project.path ? undefined : look)
      return { ...project, resolved, ...fate }
    }),
  }
}

function stateOf(seat: WorkInspectSeat, mode?: ReturnType<typeof readMode>, projects?: StoredProject[]) {
  return { epoch: seat.epoch, mode: mode ?? readMode(seat.dataRoot), projects: projects ?? readProjects(seat.dataRoot) }
}

function newPreview(seat: WorkInspectSeat, request: Extract<ProjectSetupRequest, { action: 'new' }>) {
  const root = seat.dataRoot
  const mode = readMode(root)
  const ctx = buildLookupContext(root)
  const look = exactLook(root, request.path, ctx)
  const folder = look.folder
  const canonical = folder ? (folder === request.path ? look : exactLook(root, folder, ctx)) : look
  const blocker = !folder ? `Not a folder (${look.found}).` : canonical.folder !== folder ? 'The real path cannot be entered exactly.' : canonical.known || look.known ? 'Work already knows this folder.' : canonical.namesake || look.namesake ? 'Work already knows a project with this name.'
    : !slugOf(basename(folder)) ? 'This folder has no eligible project name.' : request.kind === 'goal' && !request.wants?.trim() ? 'A goal needs your own directions.' : !HOBKIN_NEW_PROJECT.newProject ? 'This hobkin cannot register a project from here.' : null
  const effects = {
    register: !blocker,
    initializeGit: !blocker && !look.git,
    initialLocalCommit: !blocker && !look.git,
    saveDirections: !blocker && Boolean(request.wants?.trim()),
    requestYolo: !blocker && request.yolo,
    workEnabled: mode.enabled,
    autoPick: mode.autoPick,
    startsWork: false,
  }
  const disk = !blocker && folder ? directoryVersion(folder, !look.git) : null
  const { confirm: _confirm, ...intent } = request
  const version = !blocker ? hash({ intent, look, canonical, effects, disk, state: stateOf(seat, mode, ctx.records) }) : null
  return { look, effects, blocker, version, filesystemEntries: disk?.entries ?? null }
}

function setupPreview(seat: WorkInspectSeat, request: Extract<ProjectSetupRequest, { action: 'setup' }>) {
  const root = seat.dataRoot
  const mode = readMode(root)
  const records = readProjects(root)
  const listing = discover(root, request.path, mode, records)
  const byPath = new Map(listing.projects.map((project) => [project.path, project]))
  const selected = new Set<string>(), names = new Set<string>()
  const choices = request.picks.map(requested => {
    const row = byPath.get(requested)
    if (!row) return { requested, path: requested, name: basename(requested), outcome: 'skipped' as const, why: 'refused' as const, reason: 'Not an exact child offered by setup.', disk: null }
    const path = row.resolved ?? row.path
    let fate: Fate = { outcome: row.outcome, why: row.why, reason: row.reason }
    const slug = slugOf(basename(path))
    if (selected.has(path) || (['taken', 'proposed'].includes(fate.outcome) && names.has(slug))) fate = { outcome: 'skipped', why: 'namesake', reason: 'An earlier selected folder has this identity or project name.' }
    if (['taken', 'proposed'].includes(fate.outcome) && !slug) fate = { outcome: 'skipped', why: 'refused', reason: 'This folder has no eligible project name.' }
    selected.add(path)
    if (['taken', 'proposed'].includes(fate.outcome)) names.add(slug)
    return { requested, path, name: row.name, ...fate, disk: row.git && row.resolved ? directoryVersion(row.resolved).version : null }
  })
  const folder = listing.found ? realpathSync(listing.folder) : null
  const blocker = !folder ? 'Not a readable folder.' : choices.some(choice => choice.reason === 'Not an exact child offered by setup.') ? 'Pick exact paths from the offered child list.' : null
  const effects = { saveFolder: !!folder && !mode.enabled && mode.folder !== folder, savedFolder: mode.enabled ? mode.folder : folder, startsWork: false, workEnabled: mode.enabled, autoPick: mode.autoPick }
  const { confirm: _confirm, ...intent } = request
  const version = !blocker ? hash({ intent, listing, folder, choices, effects, state: stateOf(seat, mode, records), disk: folder ? directoryVersion(folder) : null }) : null
  return { folder, choices, effects, blocker, version }
}

export type ProjectSetupConfirmation = (prompt: string, signal: AbortSignal) => Promise<boolean>

/** Exact POST endpoint; state changes are only possible after matching preview and independent native approval. */
export function workProjectSetupHttp(token: string, capture: () => WorkInspectSeat | null, confirm?: ProjectSetupConfirmation) {
  const expected = Buffer.from(`Bearer ${token}`)
  let pending = false
  return (request: IncomingMessage, response: ServerResponse): boolean => {
    if (request.url !== '/work/project-setup') return false
    const reply = (status: number, body: object) => {
      if (response.destroyed || response.writableEnded) return
      let text = JSON.stringify(body)
      if (text.includes(token) || Buffer.byteLength(text) > MAX_RESPONSE) { status = 503; text = '{"ok":false,"code":"unconfirmed"}' }
      response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store', connection: 'close' }).end(text)
    }
    const refuse = (status: number, code: string) => { reply(status, { ok: false, code }); return true }
    const { localPort, remoteAddress } = request.socket
    if (request.headers.origin !== undefined || (remoteAddress !== '127.0.0.1' && remoteAddress !== '::ffff:127.0.0.1') || (request.headers.host !== `127.0.0.1:${localPort}` && request.headers.host !== `localhost:${localPort}`)) return refuse(403, 'forbidden')
    if (request.method !== 'POST') return refuse(405, 'invalid')
    const actual = Buffer.from(request.headers.authorization ?? '')
    if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return refuse(401, 'unauthorized')
    const seat = capture()
    if (!seat || request.headers['x-hobkin-home'] !== encodeURIComponent(seat.home) || request.headers['x-hobkin-data-root'] !== encodeURIComponent(seat.dataRoot)) return refuse(409, 'stale')
    if (request.headers['content-type']?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return refuse(415, 'invalid')
    if (Number(request.headers['content-length']) > MAX_BODY) return refuse(413, 'invalid')
    const stop = new AbortController()
    let reading = true, size = 0
    const chunks: Buffer[] = []
    const finish = () => { reading = false; clearTimeout(timer); chunks.length = 0 }
    const timer = setTimeout(() => { finish(); refuse(408, 'cancelled') }, 2000)
    response.once('close', () => { finish(); stop.abort() })
    request.once('error', () => { finish(); stop.abort(); refuse(400, 'invalid') })
    request.on('data', (chunk: Buffer) => {
      if (!reading) return
      size += chunk.length
      if (size > MAX_BODY) { finish(); refuse(413, 'invalid'); return }
      chunks.push(chunk)
    })
    request.once('end', () => {
      if (!reading) return
      const text = Buffer.concat(chunks, size).toString('utf8')
      finish()
      let body: unknown
      try { body = JSON.parse(text) } catch { refuse(400, 'invalid'); return }
      if (!isProjectSetupRequest(body) || text.includes(token)) { refuse(400, 'invalid'); return }
      const execute = async () => {
        if (stop.signal.aborted || !sameSeat(seat, capture())) return refuse(409, 'stale')
        const root = seat.dataRoot
        const envelope = { ok: true, home: seat.home, epoch: seat.epoch, path: body.path, action: body.action }
        const refresh = async () => {
          if (!sameSeat(seat, capture())) return
          const app = seat.app as { refresh?: () => Promise<unknown> }
          await app.refresh?.().catch(() => {})
        }
        if (body.action === 'inspect') return reply(200, { ...envelope, status: 'read', look: exactLook(root, body.path) })
        if (body.action === 'discover') return reply(200, { ...envelope, status: 'read', listing: discover(root, body.path) })
        if (body.action === 'new') {
          const preview = newPreview(seat, body)
          if (!body.confirm) return reply(200, { ...envelope, status: 'preview', ...preview })
          if (!preview.version || preview.version !== body.confirm || !preview.look.folder) return refuse(409, 'stale')
          if (!confirm) return refuse(503, 'unavailable')
          if (pending) return refuse(409, 'busy')
          pending = true
          try {
            const prompt = `Register ${JSON.stringify(preview.look.folder)} in Work as ${body.kind}? ${preview.effects.initialLocalCommit ? 'Initialize a Git repository here and create a local first commit with the eligible folder contents. ' : 'Do not change the repository. '}${preview.effects.saveDirections ? 'Save the supplied directions. ' : ''}${body.yolo ? 'Also request this project’s YOLO switch (may file readiness work; no immediate merge requested). ' : ''}${preview.effects.workEnabled && preview.effects.autoPick ? 'Work is already on with auto-pick: the project may become eligible at the next tick. ' : ''}No Work start, push, or worker launch is requested.`
            if (prompt.includes(token) || !await confirm(prompt, stop.signal)) return refuse(409, 'cancelled')
            if (stop.signal.aborted || !sameSeat(seat, capture()) || newPreview(seat, body).version !== body.confirm) return refuse(409, 'stale')
            // The UI's native registration admission; refresh afterwards only, not a director action or tick.
            const add = newProjectHandlers({ root: () => root, refresh: async () => {} })['work.project.new']
            if (!add) return refuse(503, 'unavailable')
            const done = await add({ folder: preview.look.folder, kind: body.kind, wants: body.wants })
            const project = readProjects(root).find(row => row.slug === done.slug && row.path === preview.look.folder && row.state === 'chosen')
            if (!project || (project.kind ?? 'code') !== body.kind) return refuse(503, 'unconfirmed')
            let yolo: 'not-requested' | 'enabled' | 'refused' = 'not-requested'
            if (body.yolo) {
              try {
                if (!sameSeat(seat, capture()) || stop.signal.aborted) throw Error()
                const set = yoloRuntime.setYoloProject(root, done.slug, true)
                yolo = set.on === true && set.slug === done.slug ? 'enabled' : 'refused'
              } catch { yolo = 'refused' }
              const switches = readMode(root).yoloProjects
              if (switches && typeof switches === 'object' && Object.hasOwn(switches, done.slug)) yolo = (switches as Record<string, unknown>)[done.slug] === true ? 'enabled' : 'refused'
            }
            await refresh()
            return reply(200, { ...envelope, status: 'applied', project: { slug: done.slug, name: done.name, kind: done.kind, path: project.path, state: project.state }, yolo, gitInitialized: preview.effects.initializeGit && existsSync(join(preview.look.folder, '.git')) })
          } finally { pending = false }
        }
        if (body.action !== 'setup') return refuse(400, 'invalid')
        const preview = setupPreview(seat, body)
        const choices = preview.choices.map(({ disk: _disk, ...choice }) => choice)
        if (!body.confirm) return reply(200, { ...envelope, status: 'preview', folder: preview.folder, choices, effects: preview.effects, blocker: preview.blocker, version: preview.version })
        if (!preview.version || preview.version !== body.confirm || !preview.folder) return refuse(409, 'stale')
        if (!confirm) return refuse(503, 'unavailable')
        if (pending) return refuse(409, 'busy')
        pending = true
        try {
          const prompt = `Save Work setup for ${JSON.stringify(preview.folder)}? ${preview.effects.saveFolder ? 'Save this root.' : 'Keep the current root.'}\n${choices.map(choice => `${JSON.stringify(choice.path)}: ${choice.outcome}`).join('\n')}\nWork and auto-pick will not be started or changed. No Git initialization, commit or push requested.`
          if (prompt.includes(token) || !await confirm(prompt, stop.signal)) return refuse(409, 'cancelled')
          if (stop.signal.aborted || !sameSeat(seat, capture()) || setupPreview(seat, body).version !== body.confirm) return refuse(409, 'stale')
          const picks = preview.choices.filter(choice => ['taken', 'proposed'].includes(choice.outcome))
          const pickByPath = new Map(picks.map(row => [row.path, row]))
          const pickedRequests = new Set(picks.map(pick => pick.requested))
          // Setup's own policy proposes rather than takes while auto-pick runs; do not override that policy.
          const guard = (path: string) => {
            const choice = pickByPath.get(path)
            const mode = readMode(root)
            if (stop.signal.aborted || !sameSeat(seat, capture()) || mode.enabled !== preview.effects.workEnabled || mode.autoPick !== preview.effects.autoPick || !choice || projectFate(root, path, undefined, mode).outcome !== choice.outcome || !existsSync(join(path, '.git')) || directoryVersion(path).version !== choice.disk) throw Error('The setup state or selected folder changed.')
          }
          const done = await putInWork(root, { folder: preview.folder, projects: picks.map(choice => choice.path) }, {
            ...HOBKIN_WORK,
            take: (root, path) => { guard(path); return HOBKIN_WORK.take(root, path) },
            propose: (root, project) => { guard(project.path); return HOBKIN_WORK.propose(root, project) },
          })
          const persisted = readProjects(root)
          const doneByPath = new Map(done.projects.map(row => [row.path, row]))
          const projects = choices.map(choice => {
            const actual = pickedRequests.has(choice.requested) ? doneByPath.get(choice.path) : undefined
            if (!actual) return choice
            const expected = actual.outcome === 'taken' ? 'chosen' : actual.outcome === 'proposed' ? 'proposed' : null
            if (expected && !persisted.some(row => row.path === choice.path && row.state === expected)) return { ...choice, outcome: 'skipped', why: 'refused', reason: 'The requested project state could not be verified.' }
            return { ...choice, ...actual }
          })
          await refresh()
          return reply(200, { ...envelope, status: 'applied', folder: done.folder, projects, workMode: done.workMode })
        } finally { pending = false }
      }
      void execute().catch(() => refuse(503, 'unconfirmed'))
    })
    return true
  }
}
