import { existsSync, readdirSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { Check, Errors } from 'typebox/value'
import { checkIntegration, registerIntegration, unregisterIntegration } from '#shared/commands/registry.ts'
import { REVIEWED_CONTROL_ROLES, type IntegrationManifest, type IntegrationScreen, type ReviewedControlDescriptor } from '#shared/integration/manifest.ts'
import type { IntegrationCatalogEntry } from '#shared/protocol/messages.ts'
import type { PullRequest } from '#shared/protocol/pulls.ts'
import { cleanGlosses, MOST_GLOSSES, type Dressing, type Gloss, type Spoken } from '#shared/protocol/replies.ts'
import { Unavailable, type CommandHooks } from './commands.ts'
import type { AgentTool, CommandCall, CommandDone, CommandSource, ConferenceAgents, HookedCall, HostContext, HostPart, HostPartFactory, Merged, OperatorCollection, OperatorCollectionQuery, Reply, RestrictedAgents, ToolCall, ToolHooks } from './integration-contract.ts'
import { REPOSITORY_ROOT } from './home.ts'
import { IntegrationPauses } from './integration-pauses.ts'
import { GONE } from './remote/lists.ts'
import { collectionData, collectionFailure, collectionQuery, operatorCollections, qualifiedCollection, type CollectionReadResult } from './integration-collections.ts'
import type { IncomingMessage, ServerResponse } from 'node:http'
import type { CommandOutcome } from './commands.ts'
import { ReviewedWindow } from './reviewed-window.ts'
import { reviewedAtLaunch, reviewedFolders, type ReviewedFolder } from './reviewed-source.ts'
import type { GhCall } from './review/gh.ts'
import type { WorkApp } from './work.ts'

/**
 * The integrations the host runs (_specs/065-integration-drops): the folders under `integrations/`, each with a
 * manifest and, if it has one, a host part. The core never imports one by name. This finds them when the host starts,
 * gives each part its context, and passes on what the host does: commands, tool calls, merges, state. A folder that
 * fails anywhere is logged with why and left out whole, its commands never registered.
 */

/** A folder's code, ready made: what a test hands in instead of a folder on disk. */
export interface IntegrationModule {
  /** The folder's name, which the manifest's id must equal. */
  folder: string
  /** Loaded from a reviewed external folder, even when it contributes no window. */
  external?: boolean
  window?: ReviewedWindow
  manifest: IntegrationManifest
  host?: HostPartFactory
  /** The folder of its workflows (`workflows/<name>.md`), when it has one. */
  workflows?: string
}

/** The pull requests the integrations know, as Change Review's background reads them. */
export interface KnownPulls {
  mine: readonly PullRequest[]
  waiting: readonly PullRequest[]
  sample: boolean
}

export interface IntegrationHostOptions {
  /** A folder holding one folder per integration, or the modules themselves. The repository's own folder when not given. */
  integrations?: string | readonly IntegrationModule[]
  realMacDesktop?: boolean
  live: boolean
  gh?: GhCall
  reviews?: HostContext['reviews']
  /** What a test hands each integration, by id. */
  integrationOptions?: Readonly<Record<string, Readonly<Record<string, unknown>>>>
  log?: (line: string) => void
  /** An integration's state changed: the host publishes. */
  changed: () => void
  phoneChanged?: () => void
  connected: () => boolean
  hobkin: () => WorkApp
  dataRoot: () => string
  openLocalFile?: HostContext['openLocalFile']
  /** The resolved data home when known before hobkin opens (dataRoot may not yet be available to a part). */
  pauseDataRoot?: string
  /** Optional policy deciding whether an installed integration starts at boot (`!paused` when omitted). */
  shouldStart?: (id: string, paused: boolean) => boolean
  /** Whether this host owns the home now; rechecked after asynchronous setup before saving a user change. */
  canChangeRunning?: () => boolean
  snapshotWork: () => unknown
  snapshotWorkView?: HostContext['snapshotWorkView']
  /** hobkin's workflows: starts one by its id (`<integration>/<name>`), and the rows of the snapshot's `schedules`, which say what starts each. Without it no workflow starts. */
  workflows?: {
    start(id: string, input?: unknown): Promise<{ run: string }>
    rows(): readonly unknown[]
  }
  /** How long a tool hook may take before the call goes on without it. Ten seconds when not given. */
  hookTimeoutMs?: number
  /** One question to the user's Fast tier: its answer, or null when no model can be asked. Without it, parts get no `ask`. */
  ask?: (question: { system: string; prompt: string; signal: AbortSignal }) => Promise<string | null>
}

/** What the host hands hobkin's application as `integrations` (hobkin's `src/cli/integrations.mjs`). */
export interface RuntimeIntegrations {
  tools(): { name: string; description: string; parameters: Record<string, unknown>; agents?: readonly string[] }[]
  callTool(name: string, args: unknown, call: { agent: string; id: string }, signal?: AbortSignal): Promise<{ text: string; failed?: boolean }>
  hookedTools(): string[] | 'all'
  beforeTool(call: HookedCall): Promise<{ block: string } | { args: Record<string, unknown> } | null>
  afterTool(call: HookedCall, result: { text: string; failed: boolean }): Promise<{ text?: string; failed?: boolean } | null>
  workflowFolders(): { id: string; folder: string; tools: string[] }[]
}

/** The folder the repository keeps its integrations in. */
export const INTEGRATIONS_FOLDER = join(REPOSITORY_ROOT, 'integrations')

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error))

/** The first thing wrong with a manifest's shape, or null. What the registry also checks is left to it. */
function manifestProblem(manifest: unknown): string | null {
  const given = manifest as Partial<IntegrationManifest> | null
  if (!given || typeof given !== 'object') return 'integration.ts has no default export'
  for (const field of ['id', 'name', 'line'] as const) if (typeof given[field] !== 'string') return `its manifest has no ${field}`
  if (given.experimental !== undefined && given.experimental !== true) return 'experimental must be true or omitted'
  if (!given.commands || typeof given.commands !== 'object') return 'its manifest has no commands'
  for (const [name, command] of Object.entries(given.commands)) {
    if (!command || typeof command.description !== 'string' || !command.args || (command.runs !== 'host' && command.runs !== 'view')) return `${name} is not a command definition`
  }
  if (!Array.isArray(given.screens)) return 'its manifest has no screens'
  for (const screen of given.screens) {
    if (!screen || typeof screen.id !== 'string' || typeof screen.label !== 'string' || typeof screen.line !== 'string' || !Array.isArray(screen.keywords)) return 'a screen is not a screen definition'
  }
  return null
}

/** Admit only bounded, explicit, static controls, capturing the reviewed declaration before host code runs. */
function reviewedControlScreens(module: IntegrationModule): readonly IntegrationScreen[] {
  const seen = new Set<string>()
  return Object.freeze(module.manifest.screens.map(screen => {
    if (seen.has(screen.id)) throw Error('Duplicate screen ids in the manifest.')
    seen.add(screen.id)
    const { id, label, line, keywords } = screen
    const controls = screen.controls
    const agentActivity = screen.agentActivity === true
    if (agentActivity) {
      const read = module.manifest.commands[`${module.manifest.id}.agent-activity`]
      if ((module.external && !module.window) || read?.runs !== 'host' || read.privateWindow !== true || read.hobkin) {
        throw Error('Agent activity requires a bundled or reviewed screen and a private window read command.')
      }
    }
    const captured = { id, label, line, keywords: Object.freeze([...keywords]),
      ...(screen.agentLinks === true ? { agentLinks: true as const } : {}),
      ...(agentActivity ? { agentActivity: true as const } : {}),
    }
    if (controls === undefined) return Object.freeze(captured)
    if (!module.external || !module.window) throw Error('Control descriptors require a reviewed external screen asset.')
    if (!Array.isArray(controls) || controls.length < 1 || controls.length > 24) throw Error('Invalid reviewed control descriptors.')
    const ids = new Set<string>()
    const descriptors: ReviewedControlDescriptor[] = []
    for (const control of controls) {
      if (!control || typeof control !== 'object' || Object.getPrototypeOf(control) !== Object.prototype ||
        Reflect.ownKeys(control).length !== 3 || !['id', 'label', 'role'].every(key => Object.hasOwn(Object.getOwnPropertyDescriptor(control, key) ?? {}, 'value')) ||
        typeof control.id !== 'string' || !/^[a-z][a-z0-9-]{0,31}$/.test(control.id) ||
        typeof control.label !== 'string' || control.label.length > 64 || !/^[\p{L}][\p{L}\p{M}0-9 ()&/-]*$/u.test(control.label) || control.label.trim() !== control.label ||
        !REVIEWED_CONTROL_ROLES.includes(control.role)) throw Error('Invalid reviewed control descriptor.')
      if (ids.has(control.id)) throw Error('Duplicate reviewed control ids.')
      ids.add(control.id)
      descriptors.push(Object.freeze({ id: control.id, label: control.label, role: control.role }))
    }
    return Object.freeze({ ...captured, controls: Object.freeze(descriptors) })
  }))
}

/** Whether a folder holds an integration: not hidden, and a folder. */
const isFolder = (path: string, name: string): boolean => !name.startsWith('.') && statSync(path, { throwIfNoEntry: false })?.isDirectory() === true

interface Discovered extends IntegrationModule {
  /** Kept separate from invocation: consent can expire while the host module is being imported. */
  loadHost?: () => Promise<HostPartFactory>
}

/** Discovers manifests. A host module, including its top-level code, is only imported when the integration runs. */
async function modulesIn(folder: string, log: (line: string) => void, reviewed?: ReviewedFolder): Promise<Discovered[]> {
  if (!existsSync(folder)) return []
  const found: Discovered[] = []
  for (const name of readdirSync(folder).sort()) {
    const path = join(folder, name)
    if (!isFolder(path, name)) continue
    try {
      const manifestFile = join(path, 'integration.ts')
      if (!existsSync(manifestFile)) throw Error('it has no integration.ts')
      const manifest = ((await import(pathToFileURL(manifestFile).href)) as { default?: IntegrationManifest }).default as IntegrationManifest
      let window: ReviewedWindow | undefined
      if (reviewed) {
        if (Object.values(manifest.commands).some(command => command.runs !== 'host')) throw Error('External commands must run in the host.')
        if (manifest.screens.length) {
          if (!reviewed.screens || !existsSync(join(path, 'window.tsx'))) throw Error('Screens require an explicitly reviewed window.tsx and its bundle.')
          if (manifest.screens.some(screen => screen.id !== name && !screen.id.startsWith(`${name}-`))) throw Error('External screen ids must match their folder or start with its name and a dash.')
          window = new ReviewedWindow(path)
        }
      }
      const hostFile = join(path, 'host.ts')
      const loadHost = existsSync(hostFile) ? async () => {
        const factory = ((await import(pathToFileURL(hostFile).href)) as { default?: unknown }).default
        if (typeof factory !== 'function') throw Error('host.ts has no default export that is a function')
        return factory as HostPartFactory
      } : undefined
      const workflows = join(path, 'workflows')
      found.push({ folder: name, manifest, external: !!reviewed, window, ...(loadHost ? { loadHost } : {}), ...(isFolder(workflows, 'workflows') ? { workflows } : {}) })
    } catch (error) {
      log(`The integration ${name} is left out: ${message(error)}`)
    }
  }
  return found
}

const isRefusal = (error: unknown): boolean => error instanceof Unavailable || (error instanceof Error && error.constructor.name === 'Unavailable')

import type { CommandArgDescription } from './integration-inventory-http.ts'

const SAFE_ARG_KINDS = new Set(['string', 'number', 'integer', 'boolean', 'array', 'object'] as const)
const ARG_NAME = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/
const cleanDesc = (v: unknown) => typeof v === 'string' ? v.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, ' ').trim().slice(0, 200) : ''

function describeCommandArgs(schema: unknown): CommandArgDescription[] {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return []
  const obj = schema as { properties?: Record<string, unknown>; required?: unknown }
  if (!obj.properties || typeof obj.properties !== 'object') return []
  const req = new Set(Array.isArray(obj.required) ? obj.required.filter((k): k is string => typeof k === 'string') : [])
  const out: CommandArgDescription[] = []
  for (const [name, raw] of Object.entries(obj.properties)) {
    if (out.length >= 16 || !ARG_NAME.test(name) || !raw || typeof raw !== 'object' || Array.isArray(raw)) continue
    const prop = raw as { type?: unknown; description?: unknown; enum?: unknown; anyOf?: unknown }
    const description = cleanDesc(prop.description)
    const enumVals = Array.isArray(prop.enum) ? prop.enum.filter((v): v is string => typeof v === 'string' && v.length > 0 && v.length <= 64 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v))
      : Array.isArray(prop.anyOf) ? prop.anyOf.flatMap(item => item && typeof item === 'object' && typeof (item as { const?: unknown }).const === 'string' ? [(item as { const: string }).const] : []).filter(v => v.length > 0 && v.length <= 64 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v))
      : []
    const uniqueEnum = [...new Set(enumVals)].slice(0, 16)
    const kind: CommandArgDescription['kind'] = uniqueEnum.length > 0 ? 'enum' : SAFE_ARG_KINDS.has(prop.type as 'string') ? prop.type as CommandArgDescription['kind'] : 'string'
    out.push({
      name, kind, required: req.has(name),
      ...(description ? { description } : {}),
      ...(uniqueEnum.length > 0 ? { values: uniqueEnum } : {}),
    })
  }
  return out
}

interface Installed extends Discovered {
  active?: Running
  /** Plain declarations captured at admission; inspection never asks a module for them again. */
  declaredScreens: string[]
  reviewedScreens: readonly IntegrationScreen[]
  declaredCommands: { id: string; runs: 'host' | 'view'; args: CommandArgDescription[] }[]
}

interface Running {
  lifetime: AbortController
  handlers: Record<string, (args: never) => unknown>
  window?: ReviewedWindow
  reviewedScreens: readonly IntegrationScreen[]
  manifest: IntegrationManifest
  part: HostPart
  log: (line: string) => void
  /** Its tools by the name agents know them by. */
  tools: Map<string, AgentTool<any>>
  operatorCollections: Map<string, OperatorCollection['read']>
  workflows?: string
}

/** A tool's own short name. */
const TOOL_NAME = /^[a-z][a-z0-9_]{0,40}$/
const WORKFLOW_NAME = /^[a-z0-9][a-z0-9._-]{0,79}$/
const TOOL_AGENTS = ['main', 'runs', 'durable']
const HOOK_MS = 10_000
/** How long a part may take to dress a reply, to speak a gloss, and the Fast tier to answer a part (093). */
const DRESS_MS = 45_000
const SAY_MS = 30_000
const ASK_MS = 60_000
/** The longest question a part asks the Fast tier, and the most audio one gloss speaks, as base64. */
const LONGEST_QUESTION = 200_000
const LONGEST_AUDIO = 16 * 1024 * 1024
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/

/** A part's question to the Fast tier, held to its limits and its time. */
function askWithin(ask: NonNullable<IntegrationHostOptions['ask']>, { system, prompt, signal }: { system: string; prompt: string; signal?: AbortSignal }): Promise<string | null> {
  if (typeof system !== 'string' || typeof prompt !== 'string' || !prompt.trim()) return Promise.reject(new Unavailable('A question to the Fast tier needs a prompt.'))
  if (system.length + prompt.length > LONGEST_QUESTION) return Promise.reject(new Unavailable(`A question to the Fast tier holds at most ${LONGEST_QUESTION} characters.`))
  const timeout = AbortSignal.timeout(ASK_MS)
  return ask({ system, prompt, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
}

const plain = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value
  Object.freeze(value)
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) deepFreeze(value[i])
  } else {
    for (const v of Object.values(value as Record<string, unknown>)) deepFreeze(v)
  }
  return value
}

/** The tools of a part by their names for agents, or the first thing wrong with them. */
function toolsOf(id: string, part: HostPart, taken: ReadonlySet<string>): Map<string, AgentTool<any>> {
  const tools = new Map<string, AgentTool<any>>()
  for (const tool of part.tools ?? []) {
    if (typeof tool?.name !== 'string' || !TOOL_NAME.test(tool.name)) throw Error(`a tool is named "${String(tool?.name)}", which is not a short name of lowercase letters, digits and _`)
    const full = `${id.replaceAll('-', '_')}_${tool.name}`
    if (tools.has(full) || taken.has(full)) throw Error(`the tool ${full} is given twice`)
    if (typeof tool.description !== 'string' || !tool.description.trim()) throw Error(`the tool ${tool.name} has no description`)
    if (!plain(tool.parameters) || tool.parameters.type !== 'object') throw Error(`the tool ${tool.name} has no object schema for its parameters`)
    if (typeof tool.execute !== 'function') throw Error(`the tool ${tool.name} has no execute`)
    if (tool.agents !== undefined && (!Array.isArray(tool.agents) || tool.agents.some((agent) => !TOOL_AGENTS.includes(agent)))) throw Error(`the tool ${tool.name} names agents that are not main, runs or durable`)
    const frozenParameters = deepFreeze(JSON.parse(JSON.stringify(tool.parameters)) as Record<string, unknown>)
    const frozenAgents = tool.agents ? Object.freeze([...tool.agents]) : undefined
    tools.set(full, { ...tool, parameters: frozenParameters, ...(frozenAgents ? { agents: frozenAgents } : {}) })
  }
  return tools
}

function hooksProblem(hooks: ToolHooks | undefined): string | null {
  if (hooks === undefined) return null
  if (!hooks || (hooks.tools !== 'all' && (!Array.isArray(hooks.tools) || hooks.tools.some((name) => typeof name !== 'string')))) return 'its toolHooks do not name the tools they hook'
  return null
}

const covers = (hooks: ToolHooks | undefined, name: string): boolean => hooks !== undefined && (hooks.tools === 'all' || hooks.tools.includes(name))

export class IntegrationHost {
  // Map order is discovery order and does not change when a part is resumed.
  private readonly installed = new Map<string, Installed>()
  /** A duplicate declaration cannot be used as an exact operator identity even if normal startup keeps the first. */
  private readonly ambiguousCollectionOwners = new Set<string>()
  private readonly options: IntegrationHostOptions
  private readonly pauses: IntegrationPauses
  private readonly reviewed: ReviewedFolder[]
  private serving = false
  private closed = false
  private transition: Promise<void> = Promise.resolve()
  private runningCache: Running[] = []
  private readonly runningById = new Map<string, Running>()
  private readonly toolIndex = new Map<string, { running: Running; tool: AgentTool<any> }>()
  private readonly windowByPath = new Map<string, Running>()
  private hasToolCallListener = false
  private cachedCatalog: IntegrationCatalogEntry[] | null = null
  private cachedReviewedScreens: { port: number; value: (IntegrationScreen & { integration: string; url: string })[] } | null = null
  private cachedHandlers: Record<string, (args: never) => unknown> | null = null
  private cachedRepliesFacts: { version: string | null } = { version: null }
  private cachedPulls: { parts: { part: HostPart; mine: readonly PullRequest[]; waiting: readonly PullRequest[]; sample: boolean }[]; value: KnownPulls | null } | null = null

  private constructor(options: IntegrationHostOptions, reviewed: ReviewedFolder[]) {
    this.reviewed = reviewed
    this.options = options
    this.pauses = new IntegrationPauses(() => options.pauseDataRoot ?? options.dataRoot())
  }

  private get running(): Running[] {
    return this.runningCache
  }

  private rebuildIndexes(): void {
    const running: Running[] = []
    this.runningById.clear()
    this.toolIndex.clear()
    this.windowByPath.clear()
    let hearsTools = false
    for (const entry of this.installed.values()) {
      const active = entry.active
      if (!active) continue
      running.push(active)
      this.runningById.set(active.manifest.id, active)
      for (const [name, tool] of active.tools) this.toolIndex.set(name, { running: active, tool })
      if (active.window) this.windowByPath.set(active.window.path, active)
      if (active.part.onToolCall !== undefined) hearsTools = true
    }
    this.runningCache = running
    this.hasToolCallListener = hearsTools
    this.cachedCatalog = null
    this.cachedReviewedScreens = null
    this.cachedHandlers = null
    this.cachedPulls = null
  }

  /** Loads every accepted manifest; runs its host code only if this home has not paused it. */
  static async load(options: IntegrationHostOptions): Promise<IntegrationHost> {
    const log = options.log ?? (() => {})
    const given = options.integrations ?? INTEGRATIONS_FOLDER
    const modules = typeof given === 'string' ? await modulesIn(given, log) : [...given].sort((left, right) => left.folder.localeCompare(right.folder))
    // Only the normal desktop loader consults the owner's launch setting. Injected test folders stay isolated.
    const setting = options.integrations === undefined && reviewedAtLaunch(options.realMacDesktop === true, process.env.HOBKIN_REVIEWED_INTEGRATIONS)
    const reviewed = setting ? reviewedFolders(setting, new Set(existsSync(INTEGRATIONS_FOLDER) ? readdirSync(INTEGRATIONS_FOLDER) : []), log) : []
    for (const folder of reviewed) modules.push(...await modulesIn(folder.drops, log, folder))
    const host = new IntegrationHost(options, reviewed)
    const screens = new Set<string>()
    const declaredOwners = new Set<string>()
    for (const module of modules) {
      const { folder, manifest } = module
      try {
        const problem = manifestProblem(manifest)
        if (problem) throw Error(problem)
        if (manifest.id !== folder) throw Error(`its manifest's id is "${manifest.id}", not its folder's name`)
        if (declaredOwners.has(folder)) host.ambiguousCollectionOwners.add(folder)
        declaredOwners.add(folder)
        if (manifest.experimental && module.external) throw Error('Only bundled integrations can be experimental.')
        checkIntegration(manifest)
        if (host.installed.has(folder)) throw Error(`the app already has an integration named ${folder}`)
        for (const { id } of manifest.screens) if (screens.has(id)) throw Error(`${id} is a screen the app already has.`)
        const declared = reviewedControlScreens(module)
        const entry: Installed = {
          ...module,
          reviewedScreens: module.window ? declared : [],
          declaredScreens: Array.from(declared, ({ id }) => id),
          declaredCommands: Object.entries(manifest.commands).map(([id, { runs, args }]) => ({ id, runs, args: describeCommandArgs(args) })),
        }
        if (manifest.experimental) host.pauses.requireOptIn(folder)
        const paused = host.pauses.has(folder)
        host.installed.set(folder, entry)
        try {
          const start = options.shouldStart?.(folder, paused) ?? !paused
          if (start && !(manifest.experimental && paused)) await host.activate(entry, false)
        } catch (error) {
          host.installed.delete(folder)
          host.rebuildIndexes()
          throw error
        }
        for (const { id } of declared) screens.add(id)
      } catch (error) {
        log(`The integration ${folder} is left out: ${message(error)}`)
      }
    }
    host.rebuildIndexes()
    return host
  }

  catalog(): IntegrationCatalogEntry[] {
    if (this.cachedCatalog) return this.cachedCatalog
    const catalog = [...this.installed.values()].map(({ manifest: { id, name, line, experimental, screens }, active, external }) => ({
      id, name, line, running: !!active,
      ...(experimental && { experimental }),
      ...(!external && active && screens.some(screen => screen.agentActivity) && { agentActivity: true as const }),
    }))
    this.cachedCatalog = catalog
    return catalog
  }

  /** Installed declarations, the saved pause, and only this host's active handlers. A view handler is unknown here. */
  inventoryDetails() {
    const pausedSet = this.pauses.snapshot()
    return [...this.installed].map(([id, { active, external, declaredScreens, declaredCommands, workflows }]) => ({
      id, paused: pausedSet.has(id), external: !!external,
      declaredScreens: [...declaredScreens],
      commands: declaredCommands.map(({ id, runs, args }) => ({
        id, runs, available: !active ? false : runs === 'view' ? null : Object.hasOwn(active.handlers, id),
        ...(args.length ? { args } : {}),
      })),
      workflowFolder: !!workflows,
    }))
  }

  private checkOwner(guard?: () => void): void {
    guard?.()
    if (this.closed) throw new Unavailable('The integration host is closed.')
    if (this.options.canChangeRunning?.() === false) throw new Unavailable('Open this home before changing its integrations.')
  }

  private publishChange(): void {
    if (!this.closed) this.options.changed()
  }

  /** Work that prevents pausing a part also prevents an automatic restart. Let a failed read veto the check. */
  blocksCodeReload(): boolean {
    return this.running.some(({ part }) => part.pauseBlocker?.() !== undefined)
  }

  /** Serialize user changes (including async factories/cleanup). A failed change never prevents retrying. */
  setRunning(id: string, running: boolean, guard?: () => void): Promise<void> {
    const change = this.transition.then(async () => {
      this.checkOwner(guard)
      const entry = this.installed.get(id)
      if (!entry) throw new Unavailable(`There is no installed integration named ${id}.`)
      if (running === !!entry.active) return
      if (running) {
        await this.activate(entry, true, guard)
      } else if (entry.active) {
        const { part, log, lifetime } = entry.active
        const blocker = part.pauseBlocker?.()
        if (blocker) throw new Unavailable(blocker)
        this.pauses.set(id, true)
        delete entry.active
        this.rebuildIndexes()
        unregisterIntegration(entry.manifest)
        lifetime.abort()
        // A guard checks the previous state: publish its commit now, not to a different owner after async teardown.
        try { if (guard) this.publishChange() } finally { await this.closePart(part, log) }
      }
      if (!guard) this.publishChange()
    })
    this.transition = change.catch(() => {})
    return change
  }

  private async closePart(part: HostPart, log: (line: string) => void): Promise<void> {
    try { await part.close?.() } catch (error) { log(`close failed: ${message(error)}`) }
  }

  private async activate(entry: Installed, resume: boolean, guard?: () => void): Promise<void> {
    const { manifest, host, loadHost, workflows, window } = entry
    const { id } = manifest
    const options = this.options
    const log = (line: string) => options.log?.(`${id}: ${line}`)
    checkIntegration(manifest)
    let part: HostPart | undefined
    const lifetime = new AbortController()
    const checkRunning = () => {
      if (lifetime.signal.aborted || this.closed) throw new Unavailable(`${id} is not running.`)
    }
    try {
      const context: HostContext = {
        id,
        live: options.live,
        ...(options.reviews ? { reviews: options.reviews } : {}),
        ...(options.gh ? { gh: options.gh } : {}),
        options: Object.freeze({ ...options.integrationOptions?.[id] }),
        log,
        changed: () => { if (part && entry.active?.part === part && !lifetime.signal.aborted) options.changed() },
        connected: () => !lifetime.signal.aborted && options.connected(),
        hobkin: options.hobkin,
        restrictedAgents: () => {
          checkRunning()
          const app: WorkApp & { hobkins?: { restricted?: { bind(source: string, lifetime: AbortSignal, bundledExperiment: boolean): RestrictedAgents } } } = options.hobkin()
          if (!options.live || !app.hobkins?.restricted) throw new Unavailable('Read-only agent sessions need a live local host.')
          return app.hobkins.restricted.bind(id, lifetime.signal, !entry.external && manifest.experimental === true)
        },
        ...(!entry.external && manifest.experimental === true && id === 'conference-room' ? {
          phoneChanged: () => {
            if (part && entry.active?.part === part && !lifetime.signal.aborted) options.phoneChanged?.()
          },
          conferenceAgents: () => {
            checkRunning()
            const app: WorkApp & { hobkins?: { conference?: { bind(source: string, lifetime: AbortSignal): ConferenceAgents } } } = options.hobkin()
            if (!options.live || !app.hobkins?.conference) throw new Unavailable('Conference Room needs a live local host.')
            return app.hobkins.conference.bind(id, lifetime.signal)
          },
        } : {}),
        dataRoot: options.dataRoot,
        ...(options.openLocalFile ? { openLocalFile: options.openLocalFile } : {}),
        snapshotWork: options.snapshotWork,
        ...(options.snapshotWorkView ? { snapshotWorkView: options.snapshotWorkView } : {}),
        startWorkflow: async (name, input) => {
          checkRunning()
          if (!options.workflows) throw new Unavailable('hobkin is not open in this host, so no workflow starts.')
          if (!WORKFLOW_NAME.test(name)) throw new Unavailable(`"${name}" is not a workflow's file name.`)
          return options.workflows.start(`${id}/${name}`, input)
        },
        ...(options.ask ? { ask: async (question: Parameters<NonNullable<HostContext['ask']>>[0]) => {
          checkRunning()
          const signal = question.signal ? AbortSignal.any([question.signal, lifetime.signal]) : lifetime.signal
          return askWithin(options.ask!, { ...question, signal })
        } } : {}),
      }
      guard?.()
      const factory = loadHost ? await loadHost() : host
      if (loadHost && resume) this.checkOwner(guard)
      part = factory ? await factory(context) : {}
      guard?.() // A factory may resolve after the request that started it is no longer current.
      if (!part || typeof part !== 'object') throw Error('host.ts did not give a part')
      const stray = Object.keys(part.handlers ?? {}).find((name) => !Object.hasOwn(manifest.commands, name))
      if (stray) throw Error(`host.ts handles ${stray}, which its manifest does not have`)
      const badHooks = hooksProblem(part.toolHooks)
      if (badHooks) throw Error(badHooks)
      const replies = part.replies
      if (replies !== undefined && (!replies || typeof replies.version !== 'function' || typeof replies.dress !== 'function' || (replies.say !== undefined && typeof replies.say !== 'function'))) throw Error('its replies hooks need version and dress, and say only as a function')
      const tools = toolsOf(id, part, new Set(this.toolIndex.keys()))
      const collections = entry.external ? new Map<string, OperatorCollection['read']>() : operatorCollections(id, part.operatorCollections)
      // A command may have captured its handlers before awaiting a hook; never invoke a since-closed part.
      const handlers = Object.fromEntries(Object.entries(part.handlers ?? {}).map(([name, handler]) => [name, (args: never) => { checkRunning(); return handler(args) }]))
      if (resume) {
        this.checkOwner(guard)
        if (this.serving) await part.start?.()
        this.checkOwner(guard) // No await between this check and registration, persistence and entry.active.
      }
      registerIntegration(manifest)
      try { if (resume) this.pauses.set(id, false) } catch (error) { unregisterIntegration(manifest); throw error }
      entry.active = { manifest, part, log, tools, workflows, window, reviewedScreens: entry.reviewedScreens, handlers, lifetime, operatorCollections: collections }
      this.rebuildIndexes()
    } catch (error) {
      lifetime.abort()
      if (part) await this.closePart(part, log)
      throw error
    }
    if (guard) this.publishChange() // Same turn as the commit; do not recheck a guard against the new active state.
  }

  /** An opted-in, bundled instance only. Never load a part or invoke a window command for a phone. */
  get phoneConferences(): HostPart['phoneConferences'] {
    const entry = this.installed.get('conference-room')
    const active = entry?.active
    if (this.closed || !this.options.live || entry?.external || !active || active.lifetime.signal.aborted ||
        !active.manifest.experimental || this.ambiguousCollectionOwners.has('conference-room')) return
    const read = active.part.phoneConferences
    if (!read) return
    return id => {
      if (this.closed || entry.active !== active || active.lifetime.signal.aborted) return GONE
      try { return read(id) } catch { return GONE }
    }
  }

  /** The exact active contribution lifetime, for observation and non-executing workflow handoffs. */
  workflowLifetime(id: string): AbortSignal | undefined {
    const active = this.installed.get(id)?.active
    return !this.closed && !this.pauses.has(id) && active?.workflows && !active.lifetime.signal.aborted ? active.lifetime.signal : undefined
  }

  /** Spotlight may navigate only an admitted declared screen of this exact running instance. */
  spotlightScreenLifetime(id:string, screen:string): AbortSignal|undefined {
    const entry=this.installed.get(id), active=entry?.active
    if (this.closed || this.pauses.has(id) || !active || active.lifetime.signal.aborted) return
    if (entry.external ? !active.window || active.reviewedScreens.filter(row=>row.id===screen).length!==1 : active.manifest.screens.filter(row=>row.id===screen).length!==1) return
    return active.lifetime.signal
  }

  /** Pin an exact admitted reviewed screen to its active part, not to its reusable manifest or URL. */
  reviewedScreenLifetime(id: string, screen: string): AbortSignal | undefined {
    const entry = this.installed.get(id), active = entry?.active
    if (this.closed || this.pauses.has(id) || !entry?.external || !active?.window || active.lifetime.signal.aborted ||
        active.reviewedScreens.filter(row => row.id === screen).length !== 1) return undefined
    return active.lifetime.signal
  }

  /** Pin a bundled collection's exact running host part across a window round trip. */
  operatorCollectionLifetime(id: string, collection: string): AbortSignal | undefined {
    const entry = this.installed.get(id), active = entry?.active
    if (this.closed || this.ambiguousCollectionOwners.has(id) || entry?.external || !active || this.pauses.has(id) ||
      active.lifetime.signal.aborted || !active.operatorCollections.has(collection)) return undefined
    return active.lifetime.signal
  }

  /** Read a single admitted bundled part's cached projection. Never dispatches a command, tool or hook. */
  async readOperatorCollection(id: string, collection: string, query: OperatorCollectionQuery, guard: () => void): Promise<CollectionReadResult> {
    if (!qualifiedCollection(id, collection) || !collectionQuery(query)) return collectionFailure('invalid')
    const entry = this.installed.get(id)
    const active = entry?.active
    if (!entry) return collectionFailure('not-found')
    if (this.ambiguousCollectionOwners.has(id)) return collectionFailure('unavailable')
    if (entry.external) return collectionFailure('forbidden')
    if (!active || this.pauses.has(id)) return collectionFailure('unavailable')
    const read = active.operatorCollections.get(collection)
    if (!read) return collectionFailure('not-found')
    const check = () => {
      this.checkOwner(guard)
      if (entry.active !== active || active.lifetime.signal.aborted || this.pauses.has(id)) throw Error('stale collection seat')
    }
    try { check() } catch { return collectionFailure('stale') }
    const answer = await this.guarded(() => read(Object.freeze({ ...query })), 2000)
    try { check() } catch { return collectionFailure('stale') }
    if (!answer.ok) return collectionFailure('unavailable')
    let data: object
    try { data = collectionData(answer.value) } catch { return collectionFailure('unavailable') }
    try { check() } catch { return collectionFailure('stale') }
    return { ok: true, data }
  }

  /** The ids of the integrations that loaded, in order. */
  ids(): string[] {
    return this.running.map(({ manifest }) => manifest.id)
  }

  reviewedScreens(port: number) {
    if (this.cachedReviewedScreens && this.cachedReviewedScreens.port === port) return this.cachedReviewedScreens.value
    const value = this.running.flatMap(({ manifest, window, reviewedScreens }) => !window ? [] : reviewedScreens.map(screen => ({
      ...screen, integration: manifest.id, url: `http://127.0.0.1:${port}${window.path}#${encodeURIComponent(screen.id)}`,
    })))
    this.cachedReviewedScreens = { port, value }
    return value
  }

  serveWindow(request: IncomingMessage, response: ServerResponse, run: (name: string, args: unknown) => Promise<CommandOutcome>): boolean {
    const match = request.url ? this.windowByPath.get(request.url) : undefined
    if (!match?.window) return false
    // Reading a POST body may finish after this part has already been closed.
    const check = () => { if (match.lifetime.signal.aborted) throw new Unavailable(`${match.manifest.id} is not running.`) }
    void match.window.respond(request, response, match.manifest, () => { check(); return match.part.state?.() }, (name, args) => { check(); return run(name, args) })
    return true
  }

  /** Whether any part wants to hear tool calls, so the host looks for them only then. */
  hearsToolCalls(): boolean {
    return this.hasToolCallListener
  }

  /** The parts' handlers, merged. */
  handlers(): Record<string, (args: never) => unknown> {
    if (this.cachedHandlers) return this.cachedHandlers
    const merged: Record<string, (args: never) => unknown> = {}
    for (const { handlers } of this.running) Object.assign(merged, handlers)
    this.cachedHandlers = merged
    return merged
  }

  /** A single part's state by its id, without reading unrelated parts. */
  slice(id: string): unknown {
    const running = this.runningById.get(id)
    if (!running?.part.state) return undefined
    try {
      return running.part.state()
    } catch (error) {
      running.log(`Its state could not be read: ${message(error)}`)
      return undefined
    }
  }

  /** Each part's state by its id. A part with none, or whose state cannot be read, is left out. */
  slices(): Record<string, unknown> {
    const slices: Record<string, unknown> = {}
    for (const { manifest, part, log } of this.running) {
      if (!part.state) continue
      try {
        slices[manifest.id] = part.state()
      } catch (error) {
        log(`Its state could not be read: ${message(error)}`)
      }
    }
    return slices
  }

  /** What the hooks give `runCommand`, for a command that came `from` the window or hobkin. */
  hooks(from: CommandSource): CommandHooks {
    return { from, before: (call) => this.before(call), after: (done) => this.after(done) }
  }

  /** Before a command runs: the reason a part refused it, or null. What else a hook throws is logged and ignored. */
  async before(call: CommandCall): Promise<string | null> {
    for (const { part, log, lifetime } of this.running) {
      if (lifetime.signal.aborted || !part.beforeCommand) continue
      try {
        await part.beforeCommand(call)
      } catch (error) {
        if (lifetime.signal.aborted) continue
        if (isRefusal(error)) return message(error)
        log(`beforeCommand failed for ${call.name}: ${message(error)}`)
      }
    }
    return null
  }

  /** After a command ended, with how. */
  after(done: CommandDone): void {
    this.tell((part) => part.afterCommand?.(done), `afterCommand failed for ${done.name}`)
    this.startAfter(done)
  }

  /**
   * A command that ended well starts each workflow that lists `after:<command>` in its `on`, with the command, its
   * arguments and its answer as the input. A start that fails is logged and changes nothing.
   */
  private startAfter({ name, args, outcome }: CommandDone): void {
    const { workflows } = this.options
    if (!workflows || !outcome.ok) return
    let rows: readonly unknown[] = []
    try {
      rows = workflows.rows()
    } catch (error) {
      this.options.log?.(`Workflows could not be read: ${message(error)}`)
    }
    for (const row of rows) {
      const { id, on, integration, enabled } = (row ?? {}) as { id?: unknown; on?: unknown; integration?: unknown; enabled?: unknown }
      if (typeof id !== 'string' || typeof integration !== 'string' || enabled === false || !Array.isArray(on) || !on.includes(`after:${name}`)) continue
      if (!this.installed.get(integration)?.active) continue
      workflows.start(id, { command: name, args, answer: outcome.value }).catch((error: unknown) => this.options.log?.(`${id} did not start after ${name}: ${message(error)}`))
    }
  }

  /**
   * What hobkin's application is given as `integrations`: the tools its parts offer, a call to run one, the tool
   * calls its parts hook, and the folders of workflows. Null when no part gives any, so no agent loads anything new.
   */
  runtimeOption(): RuntimeIntegrations | null {
    // A paused part's tools/hooks are unknown until it runs. Give existing application owners a live handle.
    if (![...this.installed.values()].some(({ active }) => !active || active.tools.size || active.workflows) && !this.hookedTools().length) return null
    return {
      tools: () => this.running.flatMap(({ tools }) => [...tools].map(([name, tool]) => ({
        name,
        description: tool.description,
        parameters: tool.parameters,
        ...(tool.agents ? { agents: tool.agents } : {}),
      }))),
      callTool: (name, args, call, signal) => this.callTool(name, args, call, signal),
      hookedTools: () => this.hookedTools(),
      beforeTool: (call) => this.beforeTool(call),
      afterTool: (call, result) => this.afterTool(call, result),
      workflowFolders: () => this.running.flatMap(({ manifest, tools, workflows }) => workflows ? [{ id: manifest.id, folder: workflows, tools: [...tools.keys()] }] : []),
    }
  }

  /** The tool names the parts hook, or every tool. */
  private hookedTools(): string[] | 'all' {
    const names = new Set<string>()
    for (const { part } of this.running) {
      const hooks = part.toolHooks
      if (!hooks || (!hooks.before && !hooks.after)) continue
      if (hooks.tools === 'all') return 'all'
      for (const name of hooks.tools) names.add(name)
    }
    return [...names]
  }

  private async callTool(name: string, args: unknown, call: { agent: string; id: string }, signal?: AbortSignal): Promise<{ text: string; failed?: boolean }> {
    const found = this.toolIndex.get(name)
    const running = found?.running
    const tool = found?.tool
    if (!running || !tool) return { text: `There is no tool named ${name}.`, failed: true }
    if (!Check(tool.parameters, args)) {
      const why = Errors(tool.parameters, args)[0]
      return { text: `${name} was given arguments that do not fit${why ? `: ${why.instancePath ? `${why.instancePath.slice(1).replaceAll('/', '.')} ` : ''}${why.message}` : ''}.`, failed: true }
    }
    try {
      const stopped = running.lifetime.signal
      const answer = await tool.execute(args, { agent: call.agent, id: call.id, signal: signal ? AbortSignal.any([signal, stopped]) : stopped })
      return typeof answer === 'string' ? { text: answer } : { text: String(answer?.text ?? ''), ...(answer?.failed ? { failed: true } : {}) }
    } catch (error) {
      running.log(`The tool ${name} failed: ${message(error)}`)
      return { text: message(error), failed: true }
    }
  }

  /**
   * How the parts change the way replies show, as one version the windows compare, or null when no part changes
   * them, so no window asks. A part whose version cannot be read counts as changing nothing.
   */
  repliesVersion(): string | null {
    const versions: string[] = []
    for (const { manifest, part, log } of this.running) {
      if (!part.replies) continue
      try {
        versions.push(`${manifest.id}:${String(part.replies.version())}`)
      } catch (error) {
        log(`Its replies version could not be read: ${message(error)}`)
      }
    }
    return versions.length ? versions.join(' ') : null
  }

  repliesFacts(): { version: string | null } {
    const version = this.repliesVersion()
    if (this.cachedRepliesFacts.version !== version) {
      this.cachedRepliesFacts = { version }
    }
    return this.cachedRepliesFacts
  }

  /** A finished reply as the parts show it: each part's glosses in folder order, with words an earlier part glossed
   * left to that part. A part that fails or is slow is logged and leaves the reply as written.
   */
  async dress(reply: Reply): Promise<Dressing> {
    const glosses: Gloss[] = []
    const taken = new Set<string>()
    for (const { manifest, part, log, lifetime } of this.running) {
      const hooks = part.replies
      if (lifetime.signal.aborted || !hooks) continue
      const stop = new AbortController()
      const answer = await this.guarded(() => hooks.dress({ text: reply.text, surface: reply.surface, role: reply.role }, AbortSignal.any([stop.signal, lifetime.signal])), DRESS_MS)
      if (lifetime.signal.aborted) continue
      if (!answer.ok) {
        stop.abort()
        log(`It could not change a reply: ${answer.why}`)
        continue
      }
      for (const gloss of cleanGlosses(answer.value, { by: manifest.id, from: manifest.name, speaks: typeof hooks.say === 'function' })) {
        if (!taken.has(gloss.text)) {
          taken.add(gloss.text)
          glosses.push(gloss)
        }
      }
    }
    return { glosses: glosses.slice(0, MOST_GLOSSES) }
  }

  /** A gloss's shown words as speech, from the part that gave the gloss. Refused with that part's reason when it cannot. */
  async say(by: string, text: string, lang: string | null): Promise<Spoken> {
    const running = this.runningById.get(by)
    const hooks = running?.part.replies
    if (!running || !hooks?.say) throw new Unavailable(`${by} does not speak words of replies.`)
    const stop = new AbortController()
    const answer = await this.guarded(() => hooks.say!({ text, lang }, AbortSignal.any([stop.signal, running.lifetime.signal])), SAY_MS)
    if (running.lifetime.signal.aborted) throw new Unavailable(`${by} is not running.`)
    if (!answer.ok) {
      stop.abort()
      running.log(`It could not speak a gloss: ${answer.why}`)
      throw new Unavailable(answer.why)
    }
    const { audio, type } = (answer.value ?? {}) as { audio?: unknown; type?: unknown }
    if (typeof audio !== 'string' || !audio || audio.length > LONGEST_AUDIO || !BASE64.test(audio)) throw new Unavailable(`${by} gave no audio for those words.`)
    return { audio, type: typeof type === 'string' && /^audio\/[a-z0-9.+-]{1,40}$/i.test(type) ? type : 'audio/wav' }
  }

  /** Runs one hook, giving up on it after its time: a tool hook's, unless `ms` says. */
  private async guarded<Value>(run: () => Value | Promise<Value>, ms = this.options.hookTimeoutMs ?? HOOK_MS): Promise<{ ok: true; value: Value } | { ok: false; why: string }> {
    let timer: ReturnType<typeof setTimeout> | undefined
    const slow = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(Error(`it did not answer within ${ms / 1000} seconds`)), ms)
      timer.unref()
    })
    try {
      return { ok: true, value: await Promise.race([run(), slow]) }
    } catch (error) {
      return { ok: false, why: message(error) }
    } finally {
      clearTimeout(timer)
    }
  }

  /** The hooks of the parts, in folder order, that cover a tool. */
  private hooksFor(name: string, step: 'before' | 'after') {
    return this.running.filter(({ part }) => part.toolHooks?.[step] && covers(part.toolHooks, name))
  }

  private async beforeTool(call: HookedCall): Promise<{ block: string } | { args: Record<string, unknown> } | null> {
    let args = call.args
    let changed = false
    for (const { manifest, part, log, lifetime } of this.hooksFor(call.name, 'before')) {
      if (lifetime.signal.aborted) continue
      const hooks = part.toolHooks!
      const answer = await this.guarded(() => hooks.before!({ ...call, args }))
      if (lifetime.signal.aborted) continue
      if (!answer.ok) {
        log(`Its before hook failed for ${call.name}, so the call ${hooks.failClosed ? 'was refused' : 'went through'}: ${answer.why}`)
        if (hooks.failClosed) return { block: `The ${manifest.id} integration's check of this call failed, so it was refused: ${answer.why}.` }
        continue
      }
      const value = answer.value as { block?: unknown; args?: unknown } | void
      if (value && typeof value.block === 'string' && value.block.trim()) return { block: value.block }
      if (value && plain(value.args)) {
        args = value.args
        changed = true
      }
    }
    return changed ? { args } : null
  }

  private async afterTool(call: HookedCall, result: { text: string; failed: boolean }): Promise<{ text?: string; failed?: boolean } | null> {
    let current = result
    let changed = false
    for (const { manifest, part, log, lifetime } of this.hooksFor(call.name, 'after')) {
      if (lifetime.signal.aborted) continue
      const hooks = part.toolHooks!
      const answer = await this.guarded(() => hooks.after!(call, current))
      if (lifetime.signal.aborted) continue
      if (!answer.ok) {
        log(`Its after hook failed for ${call.name}, so ${hooks.failClosed ? 'its result was withheld' : 'the agent read it as it was'}: ${answer.why}`)
        if (hooks.failClosed) return { text: `The ${manifest.id} integration's check of this result failed, so it is withheld: ${answer.why}.`, failed: true }
        continue
      }
      const value = answer.value as { text?: unknown; failed?: unknown } | void
      if (value && (typeof value.text === 'string' || typeof value.failed === 'boolean')) {
        current = { text: typeof value.text === 'string' ? value.text : current.text, failed: typeof value.failed === 'boolean' ? value.failed : current.failed }
        changed = true
      }
    }
    return changed ? current : null
  }

  /** A tool call of an agent, as it starts or as it ends. */
  toolCall(call: ToolCall): void {
    this.tell((part) => part.onToolCall?.(call), `onToolCall failed for ${call.name}`)
  }

  /** A pull request that left the open ones: merged through the app, or merged or closed elsewhere as the host saw it. */
  merged(pull: Merged): void {
    this.tell((part) => part.onMerged?.(pull), 'onMerged failed')
  }

  /**
   * The open pull requests the parts know, together, or null when none says. A part with made-up ones is heard only
   * when no part has real ones, so a sample is never reviewed beside the real.
   */
  pulls(): KnownPulls | null {
    const known: { part: HostPart; mine: readonly PullRequest[]; waiting: readonly PullRequest[]; sample: boolean }[] = []
    for (const { part, log } of this.running) {
      if (!part.pulls) continue
      try {
        const pulls = part.pulls()
        if (pulls) known.push({ part, mine: pulls.mine, waiting: pulls.waiting, sample: pulls.sample })
      } catch (error) {
        log(`Its pull requests could not be read: ${message(error)}`)
      }
    }
    const prev = this.cachedPulls
    if (
      prev &&
      prev.parts.length === known.length &&
      prev.parts.every((p, i) => {
        const k = known[i]!
        return p.part === k.part && p.mine === k.mine && p.waiting === k.waiting && p.sample === k.sample
      })
    ) {
      return prev.value
    }
    let value: KnownPulls | null
    if (!known.length) {
      value = null
    } else if (known.length === 1) {
      const only = known[0]!
      value = { mine: only.mine, waiting: only.waiting, sample: only.sample }
    } else {
      const real = known.filter(({ sample }) => !sample)
      const used = real.length ? real : known
      value = { mine: used.flatMap(({ mine }) => mine), waiting: used.flatMap(({ waiting }) => waiting), sample: real.length === 0 }
    }
    this.cachedPulls = { parts: known, value }
    return value
  }

  /** Once the host is serving. */
  start(): void {
    if (this.closed || this.serving) return
    this.serving = true
    this.tell((part) => part.start?.(), 'start failed')
  }

  /** Once the host stops: the parts close, and the commands and screens leave the registry. */
  close(): void {
    if (this.closed) return
    this.closed = true
    for (const entry of this.installed.values()) {
      const running = entry.active
      if (!running) continue
      delete entry.active
      unregisterIntegration(entry.manifest)
      running.lifetime.abort()
      void this.closePart(running.part, running.log)
    }
    this.installed.clear()
    this.rebuildIndexes()
    for (const folder of this.reviewed.splice(0)) folder.close()
  }

  /** Calls a hook on each part. What it throws, or what a promise it returns rejects with, is logged and changes nothing. */
  private tell(call: (part: HostPart) => unknown, what: string): void {
    for (const { part, log } of this.running) {
      try {
        const result = call(part)
        if (result instanceof Promise) result.catch((error: unknown) => log(`${what}: ${message(error)}`))
      } catch (error) {
        log(`${what}: ${message(error)}`)
      }
    }
  }
}
