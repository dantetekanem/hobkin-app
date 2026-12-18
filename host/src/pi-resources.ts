import { closeSync, constants, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { piAgentDirFor } from './integrations.ts'
import type { ExtensionIdentity, ExtensionSource, PiExtension, PiPackageInfo } from './pi-extensions.ts'
import { scrubText } from '#shared/integrations/redact.ts'
import { loadPiCodingAgent, piCodingAgentFile } from './pi.ts'
import type { PiSkill, SkillSource } from './skills.ts'

/**
 * Skills and Pi extensions over Pi's own code (_specs/039-skills-and-extensions). Pi's resources are what `pi config`
 * lists for the user: `DefaultPackageManager.resolve` over Pi's settings, told to skip a package that is missing, so
 * nothing is installed. A skill is what `loadSkills` reads from its file. A turn off or on is what `pi config` writes
 * for a press of space (`ResourceList.toggleResource`). Updates are what Pi's startup notice checks
 * (`checkForAvailableUpdates`), which only reads. Pi does not export its config selector or its list of built-in
 * extensions by name, so they are imported by their files next to Pi's entry, as Integrations does Pi's MCP code.
 */

/** One resource as Pi resolves it. Only what this file reads. */
interface PiResolvedResource {
  path: string
  enabled: boolean
  metadata: { source: string; scope: string; origin: 'package' | 'top-level'; baseDir?: string }
}

interface PiResolvedPaths {
  extensions: PiResolvedResource[]
  skills: PiResolvedResource[]
  prompts: PiResolvedResource[]
  themes: PiResolvedResource[]
}

interface PiSettings {
  drainErrors(): { error: Error }[]
  flush(): Promise<void>
  getGlobalSettings?(): { packages?: (string | { source: string })[] }
}

/** How Pi reads a package source (`DefaultPackageManager.parseSource`). Private in Pi's types. */
interface PiParsedSource {
  type: 'npm' | 'git' | 'local'
  name?: string
  host?: string
  path?: string
  pinned?: boolean
}

interface PiPackageManager {
  resolve(onMissing: (source: string) => Promise<'install' | 'skip' | 'error'>): Promise<PiResolvedPaths>
  listConfiguredPackages(): { source: string; scope: 'user' | 'project'; installedPath?: string }[]
  checkForAvailableUpdates(): Promise<{ source: string }[]>
  parseSource?(source: string): PiParsedSource
  getInstalledPath?(source: string, scope: 'user' | 'project'): string | undefined
  /** Pi's legacy machine-global npm fallback, independently of the selected agent directory. */
  getLegacyGlobalNpmInstallPath?(source: PiParsedSource): string | undefined
}

interface PiLoadedSkills {
  skills: { name: string; description: string; filePath: string; disableModelInvocation: boolean }[]
  diagnostics: { type: string; message: string; collision?: { winnerPath: string; loserPath: string } }[]
}

/** The exports of Pi's entry this file uses. */
interface PiResourcesSdk {
  SettingsManager: { create(cwd: string, agentDir: string, options: { projectTrusted: boolean }): PiSettings }
  DefaultPackageManager: new (options: { cwd: string; agentDir: string; settingsManager: PiSettings; builtinExtensions: string[] }) => PiPackageManager
  loadSkills(options: { cwd: string; agentDir: string; skillPaths: string[]; includeDefaults: boolean }): PiLoadedSkills
}

/** `pi config`'s list. Its items and its toggle are private in Pi's types, so they are reached by name and checked first. */
interface PiResourceList {
  flatItems?: { type: string; item?: { path: string; resourceType: string; enabled: boolean } }[]
  toggleResource?(item: unknown): boolean | undefined
}

interface PiConfigSelectorModule {
  ConfigSelectorComponent: new (
    resolved: { global: PiResolvedPaths; project: PiResolvedPaths },
    settings: PiSettings,
    cwd: string,
    agentDir: string,
    onClose: () => void,
    onExit: () => void,
    requestRender: () => void,
    terminalHeight: number,
    writeScope: 'global',
    projectModeAvailable: boolean,
  ) => { getResourceList(): PiResourceList }
}

interface PiBuiltInsModule {
  builtInExtensions: { name: string }[]
}

const BUILTIN = 'builtin:'
const nothing = () => {}

interface PiView {
  settings: PiSettings
  manager: PiPackageManager
  /** What Pi could not read in its settings, in its own words. */
  problems: string[]
}

/** Pi's settings and package manager at `agentDir`, and `pi config`'s own turn off or on, over Pi's code loaded once. */
async function piAt({ agentDir, cwd, isolatePackages = false }: { agentDir: string; cwd: string; isolatePackages?: boolean }) {
  const [sdk, selector, builtIns] = (await Promise.all([
    loadPiCodingAgent(),
    import(piCodingAgentFile('./modes/interactive/components/config-selector.js')),
    import(piCodingAgentFile('./extensions/index.js')),
  ])) as unknown as [PiResourcesSdk, PiConfigSelectorModule, PiBuiltInsModule]
  if (typeof selector.ConfigSelectorComponent !== 'function') throw Error('this Pi has no pi config selector where hobkin looks for it')
  const builtinExtensions = builtIns.builtInExtensions.map(({ name }) => name)

  /** Pi's settings as they are now. Only the user's own: a project's settings are never read. */
  const open = (): PiView => {
    const settings = sdk.SettingsManager.create(cwd, agentDir, { projectTrusted: false })
    const problems = settings.drainErrors().map(({ error }) => `Pi could not read its settings: ${error.message}`)
    const manager = new sdk.DefaultPackageManager({ cwd, agentDir, settingsManager: settings, builtinExtensions })
    if (typeof manager.parseSource !== 'function') throw Error('this Pi reads package sources in a way hobkin does not know')
    if (isolatePackages) {
      if (typeof manager.getLegacyGlobalNpmInstallPath !== 'function') throw Error('This Pi cannot isolate the selected agent package root.')
      // A scripted agent cannot discover or mutate a same-name package in the desktop user's global npm tree.
      manager.getLegacyGlobalNpmInstallPath = () => undefined
    }
    return { settings, manager, problems }
  }

  /** Every resource as `pi config` lists it. Told to skip what is missing, Pi's resolver installs nothing: Pi does it itself when it next starts. */
  const read = async (): Promise<PiView & { resolved: PiResolvedPaths }> => {
    const view = open()
    const resolved = await view.manager.resolve(async () => 'skip')
    const usersOwn = (resources: PiResolvedResource[]) => resources.filter(({ metadata }) => metadata.scope !== 'project')

    return {
      ...view,
      resolved: {
        extensions: usersOwn(resolved.extensions),
        skills: usersOwn(resolved.skills),
        prompts: usersOwn(resolved.prompts),
        themes: usersOwn(resolved.themes),
      },
    }
  }

  /** What `pi config` does when space is pressed on this resource: the entry it writes, through Pi's settings code. */
  const setEnabled = async (type: 'skills' | 'extensions', path: string, on: boolean, expected?: ExtensionIdentity, expectedSkill?: PiSkill): Promise<void> => {
    const { settings, manager, resolved, problems } = await read()
    // Pi does not write a settings file it could not read, so the reason goes back instead.
    if (problems.length > 0) throw Error(problems.join(' '))
    if (type === 'extensions' && expected) {
      const found = resolved.extensions.filter(resource => resource.path === path)
      const resource = found.length === 1 ? found[0] : undefined
      const source = resource?.metadata.origin === 'package' ? resource.metadata.source : null
      const pkg = source === null ? undefined : configuredPackageFor(settings, manager, source)
      const version = pkg?.folder ? versionIn(pkg.folder) : null
      if (!resource || extensionOrigin(resource) !== expected.from || (source===null?null:scrubText(source)) !== expected.package || resource.enabled !== expected.on || version !== expected.version) throw Error('The discovered extension changed since it was selected.')
    }

    if (type === 'skills' && expectedSkill) {
      const found = resolved.skills.filter(resource => resource.path === path)
      if (found.length !== 1) throw Error('The discovered skill changed since it was selected.')
      const projected = projectSingleSkill(sdk, cwd, agentDir, resolved, settings, manager, found[0]!)
      if (JSON.stringify(projected) !== JSON.stringify(expectedSkill)) throw Error('The discovered skill changed since it was selected.')
    }

    // `pi config`'s own screen, built but never drawn or closed, for its list and the toggle behind its space key.
    const terminalRows = 24
    const configScreen = new selector.ConfigSelectorComponent({ global: resolved, project: resolved }, settings, cwd, agentDir, nothing, nothing, nothing, terminalRows, 'global', false)
    const list = configScreen.getResourceList()
    if (!Array.isArray(list.flatItems) || typeof list.toggleResource !== 'function') throw Error('this Pi has no pi config toggle where hobkin looks for it. pi config in a terminal still does it')

    const listed = list.flatItems.find((entry) => entry.type === 'item' && entry.item?.resourceType === type && entry.item.path === path)
    if (!listed?.item) throw Error('pi config does not list it')
    if (listed.item.enabled === on) return

    list.toggleResource(listed.item)
    await settings.flush()
    const errors = settings.drainErrors()
    if (errors.length > 0) throw Error(errors.map(({ error }) => error.message).join(' '))
  }

  return { sdk, settingsPath: join(agentDir, 'settings.json'), open, read, setEnabled }
}

/** A package's short name: its npm name, its git repository, or its folder's name. */
function nameOf(parsed: PiParsedSource, source: string, folder: string | undefined): string {
  if (parsed.type === 'npm' && parsed.name) return parsed.name
  if (parsed.type === 'git' && parsed.host && parsed.path) return `${parsed.host}/${parsed.path}`
  return basename(folder ?? source)
}

function versionIn(folder: string): string | null {
  try {
    const { version } = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8')) as { version?: unknown }
    return typeof version === 'string' ? version : null
  } catch {
    return null
  }
}

/** The packages in the user's own settings, in their order, with their short names. */
function packagesOf(manager: PiPackageManager): { source: string; parsed: PiParsedSource; name: string; folder: string | undefined }[] {
  return manager
    .listConfiguredPackages()
    .filter(({ scope }) => scope === 'user')
    .map(({ source, installedPath }) => {
      const parsed = manager.parseSource!(source)
      return { source, parsed, name: nameOf(parsed, source, installedPath), folder: installedPath }
    })
}

/** Resolve the installed path for one configured user package without resolving unrelated packages. */
function configuredPackageFor(
  settings: PiSettings,
  manager: PiPackageManager,
  source: string,
): { source: string; folder: string | undefined } | undefined {
  if (typeof settings.getGlobalSettings === 'function' && typeof manager.getInstalledPath === 'function') {
    const packages = settings.getGlobalSettings().packages ?? []
    const match = packages.find((pkg) => (typeof pkg === 'string' ? pkg : pkg.source) === source)
    if (match === undefined) return undefined
    return { source, folder: manager.getInstalledPath(source, 'user') }
  }
  const match = manager.listConfiguredPackages().find((pkg) => pkg.scope === 'user' && pkg.source === source)
  return match ? { source: match.source, folder: match.installedPath } : undefined
}

/** A skill resource is its file. A folder holds it as SKILL.md, as Pi's resource loader reads it. */
function skillFile(path: string): string {
  try {
    return statSync(path).isDirectory() && existsSync(join(path, 'SKILL.md')) ? join(path, 'SKILL.md') : path
  } catch {
    return path
  }
}

function realFile(path: string): string {
  try {
    return realpathSync(path)
  } catch {
    return path
  }
}

/** The name Pi falls back on for a file it does not read: the folder of a SKILL.md, or the file's own name. */
const fallbackName = (file: string) => (basename(file) === 'SKILL.md' ? basename(dirname(file)) : basename(file).replace(/\.md$/, ''))

function skillOrigin({ metadata }: PiResolvedResource, resolvedAgentDir: string): PiSkill['from'] {
  if (metadata.origin === 'package') return 'package'
  if (metadata.source === 'local') return 'settings'
  // Pi finds the rest in its own skills folder, or in the Agent Skills one under the home folder (`~/.agents`), each with its own base.
  const inAgentSkills = metadata.baseDir !== undefined && basename(metadata.baseDir) === '.agents' && resolve(metadata.baseDir) !== resolvedAgentDir
  return inAgentSkills ? 'agents' : 'folder'
}

/** The package a skill comes from, by its source and short name, or null for one that comes from no package. */
function packageOf({ metadata }: PiResolvedResource, names: ReadonlyMap<string, string>): PiSkill['package'] {
  if (metadata.origin !== 'package') return null
  return { source: metadata.source, name: names.get(metadata.source) ?? basename(metadata.source) }
}

/** For each file Pi drops because an earlier skill has its name, the file it keeps instead, from `loadSkills`' own reports. */
function keptInstead(diagnostics: PiLoadedSkills['diagnostics']): Map<string, string> {
  const kept = new Map<string, string>()
  for (const { type, collision } of diagnostics) {
    if (type === 'collision' && collision) kept.set(collision.loserPath, collision.winnerPath)
  }
  return kept
}

/** Why Pi reads no skill in a file, in its own words. */
const problemIn = (diagnostics: PiLoadedSkills['diagnostics']) => diagnostics.find(({ type }) => type !== 'collision')?.message ?? 'Pi does not read it as a skill.'

function extensionOrigin({ metadata }: PiResolvedResource): PiExtension['from'] {
  if (metadata.source === 'builtin') return 'built-in'
  if (metadata.origin === 'package') return 'package'
  return metadata.source === 'local' ? 'settings' : 'folder'
}

/** An extension's name as `pi config` shows it: a built-in's own, or the file with its folder when the folder says more. */
function extensionName({ path, metadata }: PiResolvedResource): string {
  if (metadata.source === 'builtin') return path.slice(BUILTIN.length)
  const folder = basename(dirname(path))
  return folder === 'extensions' ? basename(path) : `${folder}/${basename(path)}`
}

/** The start of a file, at most `limit` bytes. */
function readStart(path: string, limit: number): { text: string; cut: boolean } {
  const descriptor = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const stat = fstatSync(descriptor)
    if (!stat.isFile() || realpathSync(path) !== path) throw Error('The discovered resource is not a regular canonical file.')
    const current = statSync(path)
    if (current.dev !== stat.dev || current.ino !== stat.ino) throw Error('The discovered resource changed before reading.')
    const size = stat.size
    const buffer = Buffer.alloc(Math.min(size, limit))
    const read = readSync(descriptor, buffer, 0, buffer.length, 0)
    return { text: buffer.subarray(0, read).toString('utf8'), cut: size > limit }
  } finally {
    closeSync(descriptor)
  }
}

function buildSkill(
  resource: PiResolvedResource,
  file: string,
  skill: PiLoadedSkills['skills'][number] | null,
  diagnostics: PiLoadedSkills['diagnostics'],
  shadowedBy: ReadonlyMap<string, string>,
  resolvedAgentDir: string,
  names: ReadonlyMap<string, string>,
): PiSkill {
  return {
    path: resource.path,
    file: realFile(file),
    enabled: resource.enabled,
    from: skillOrigin(resource, resolvedAgentDir),
    package: packageOf(resource, names),
    name: skill?.name ?? fallbackName(file),
    description: skill?.description ?? '',
    commandOnly: skill?.disableModelInvocation ?? false,
    shadowedBy: shadowedBy.get(file) ?? null,
    problem: skill ? null : problemIn(diagnostics),
  }
}

/** Project the exact same Pi reading for discovery and for revalidation in the selector write. */
function projectSkills(sdk: PiResourcesSdk, cwd: string, agentDir: string, resolved: PiResolvedPaths, manager: PiPackageManager): PiSkill[] {
  const loadSkills = (skillPaths: string[]) => sdk.loadSkills({ cwd, agentDir, skillPaths, includeDefaults: false })
  const resolvedAgentDir = resolve(agentDir)
  const names = new Map(packagesOf(manager).map(({ source, name }) => [source, name]))
  const entries = resolved.skills.map((resource) => ({ resource, file: skillFile(resource.path) }))
  const enabledFiles = entries.filter(({ resource }) => resource.enabled).map(({ file }) => file)
  const together = enabledFiles.length > 0 ? loadSkills(enabledFiles) : { skills: [], diagnostics: [] }
  const loadedByPath = new Map(together.skills.map((skill) => [skill.filePath, skill]))
  const shadowedBy = keptInstead(together.diagnostics)
  return entries.map(({ resource, file }): PiSkill => {
    const loaded = resource.enabled ? loadedByPath.get(file) : undefined
    if (loaded) return buildSkill(resource, file, loaded, [], shadowedBy, resolvedAgentDir, names)
    // Read disabled, directory, invalid, shadowed, or duplicate-symlink entries individually to retain them in Pi's list.
    const one = loadSkills([file])
    return buildSkill(resource, file, one.skills[0] ?? null, one.diagnostics, shadowedBy, resolvedAgentDir, names)
  })
}

/** Project one skill for selector revalidation without parsing every unrelated skill twice. */
function projectSingleSkill(
  sdk: PiResourcesSdk,
  cwd: string,
  agentDir: string,
  resolved: PiResolvedPaths,
  settings: PiSettings,
  manager: PiPackageManager,
  entry: PiResolvedResource,
): PiSkill {
  const loadSkills = (skillPaths: string[]) => sdk.loadSkills({ cwd, agentDir, skillPaths, includeDefaults: false })
  const resolvedAgentDir = resolve(agentDir)
  const names = new Map<string, string>()
  if (entry.metadata.origin === 'package') {
    const pkg = configuredPackageFor(settings, manager, entry.metadata.source)
    if (pkg) names.set(pkg.source, nameOf(manager.parseSource!(pkg.source), pkg.source, pkg.folder))
  }
  const file = skillFile(entry.path)
  if (!entry.enabled) {
    const one = loadSkills([file])
    return buildSkill(entry, file, one.skills[0] ?? null, one.diagnostics, new Map(), resolvedAgentDir, names)
  }
  // Pi's loadSkills resolves name collisions strictly first-wins in array order, so later enabled entries cannot shadow this one.
  const prefixFiles: string[] = []
  for (const resource of resolved.skills) {
    if (!resource.enabled) continue
    prefixFiles.push(resource === entry ? file : skillFile(resource.path))
    if (resource === entry) break
  }
  const together = loadSkills(prefixFiles)
  const shadowedBy = keptInstead(together.diagnostics)
  const loaded = together.skills.find((skill) => skill.filePath === file)
  if (loaded) return buildSkill(entry, file, loaded, [], shadowedBy, resolvedAgentDir, names)
  const one = prefixFiles.length === 1 ? together : loadSkills([file])
  return buildSkill(entry, file, one.skills[0] ?? null, one.diagnostics, shadowedBy, resolvedAgentDir, names)
}

/** Pi's skills in `agentDir`: every one `pi config` lists for the user, each as Pi's own `loadSkills` reads it. */
export async function piSkillSource({ agentDir, cwd, isolatePackages = true }: { agentDir: string; cwd: string; isolatePackages?: boolean }): Promise<SkillSource> {
  const pi = await piAt({ agentDir, cwd, isolatePackages })
  return {
    settingsPath: pi.settingsPath,
    list: async () => {
      const { resolved, manager, problems } = await pi.read()
      return { skills: projectSkills(pi.sdk,cwd,agentDir,resolved,manager), problems }
    },
    setEnabled: (path, on, expectedSkill) => pi.setEnabled('skills', path, on, undefined, expectedSkill),
    read: (path, limit, expectedFile) => {
      const file = realpathSync(skillFile(path))
      if (expectedFile !== undefined && file !== expectedFile) throw Error('The discovered skill now resolves to a different file.')
      return readStart(file, limit)
    },
  }
}

/** Pi's packages and extensions in `agentDir`, as `pi config` lists them for the user, and Pi's own check for updates. */
export async function piExtensionSource({ agentDir, cwd, isolatePackages = true }: { agentDir: string; cwd: string; isolatePackages?: boolean }): Promise<ExtensionSource> {
  const pi = await piAt({ agentDir, cwd, isolatePackages })

  return {
    settingsPath: pi.settingsPath,
    list: async () => {
      const { resolved, manager, problems } = await pi.read()
      const skillCounts = new Map<string, number>()
      for (const { metadata } of resolved.skills) {
        if (metadata.origin === 'package') skillCounts.set(metadata.source, (skillCounts.get(metadata.source) ?? 0) + 1)
      }
      const packages = packagesOf(manager).map(
        ({ source, parsed, name, folder }): PiPackageInfo => ({
          source,
          name,
          kind: parsed.type,
          version: folder ? versionIn(folder) : null,
          folder: folder ?? null,
          installed: folder !== undefined,
          pinned: parsed.pinned === true,
          skills: skillCounts.get(source) ?? 0,
        }),
      )
      const extensions = resolved.extensions.map(
        (resource): PiExtension => ({
          path: resource.path,
          name: extensionName(resource),
          file: resource.metadata.source === 'builtin' ? null : resource.path,
          enabled: resource.enabled,
          from: extensionOrigin(resource),
          package: resource.metadata.origin === 'package' ? resource.metadata.source : null,
        }),
      )
      return { packages, extensions, problems }
    },
    setEnabled: (path, on, expected) => pi.setEnabled('extensions', path, on, expected),
    updates: async () => {
      // Offline, Pi checks nothing (its own reading of PI_OFFLINE), and "no update found" would then be wrong.
      const offline = /^(1|true|yes)$/i.test(process.env.PI_OFFLINE ?? '')
      if (offline) throw Error('PI_OFFLINE is set, so Pi checks nothing')

      const found = await pi.open().manager.checkForAvailableUpdates()
      return found.map(({ source }) => source)
    },
  }
}

/**
 * The Pi folder a host uses unless it is handed a source (023-integrations, `piAgentDirFor`): Pi's own for a live
 * host, and for a scripted one the folder in PI_CODING_AGENT_DIR or its own agent folder in the home. Pi runs its
 * commands, such as `npm view`, from that folder too.
 */
async function agentDirFor({ live, root }: { live: boolean; root: string }): Promise<string> {
  const pi = await loadPiCodingAgent()
  return piAgentDirFor({ live, root, env: process.env, piAgentDir: () => pi.getAgentDir() })
}

export async function piSkillSourceFor(where: { live: boolean; root: string }): Promise<SkillSource> {
  const agentDir = await agentDirFor(where)
  return piSkillSource({ agentDir, cwd: agentDir, isolatePackages: !where.live || Boolean(process.env.PI_CODING_AGENT_DIR) })
}

export async function piExtensionSourceFor(where: { live: boolean; root: string }): Promise<ExtensionSource> {
  const agentDir = await agentDirFor(where)
  return piExtensionSource({ agentDir, cwd: agentDir, isolatePackages: !where.live || Boolean(process.env.PI_CODING_AGENT_DIR) })
}
