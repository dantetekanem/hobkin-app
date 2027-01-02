/**
 * Stages what the host needs to run inside the app into dist/package/, from scratch each time. On Linux it stages for
 * Linux and this computer's chip:
 *
 *   bun scripts/package/stage.ts [--time <ISO time>] [--client <dir> --client-commit <sha>] [--runtime <dir> --runtime-commit <sha>]
 *                                 [--chip aarch64] [--bun <official Bun binary>]
 *
 *   app/             the host's files, found by following its imports from host/src/main.ts, a package.json for
 *                    them, and node_modules: the host's own packages and Hobkin with its libraries. Only
 *                    HOBKIN_BUNDLE_PI=1 includes the Pi coding agent and CLI.
 *                    Prebuilt native modules for another platform or the other Mac chip are left out.
 *   bun/bin/bun    the official Bun binary for the chip: `--bun`, or the one the Hobkin checkout downloaded
 *   manifest.json    what went in, from which commits, and how big each part is
 *
 * By default the client's files come from this repository's working tree and Hobkin's from the checkout
 * `node_modules/hobkin` links to. `--client` and `--runtime` name folders made with `git archive`, so a release is
 * staged from committed states while others edit the working trees. Both lockfiles come from those same revisions.
 *
 * The Tauri build copies dist/package into the app as resources. `sign.ts` signs its Mach-O files, and `check.ts`
 * proves that a copy of it runs alone. Packages come from the Bun store with --offline, so staging never reaches the
 * network, except for registry metadata on Linux: the pinned Bun is obtained beforehand (`build.ts`) and named with
 * `--bun`.
 */
import { spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { chmodSync, copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { isBuiltin } from 'node:module'
import { tmpdir } from 'node:os'
import { basename, dirname, join, posix, relative, resolve, sep } from 'node:path'
import {
  appPackage,
  classifyTarget,
  integrationEntries,
  mapImport,
  bunBinaryProblems,
  packageManifest,
  packageNameOf,
  referencesIn,
  stageArguments,
  undeclaredPackages,
  assertLockedSubset,
  type RootPackage,
  type StagedCommit,
  type StagedFrom,
} from './rules.ts'
import { coversChip, elfForChip, foreignPlatformFolder, type BinaryFormat } from './binaries.ts'
import type { Chip } from './feed.ts'
import { bundlePi, runtimeInstallManifest, unexpectedPiArtifact } from './pi.ts'
import { bytesUnder, entriesUnder, formatOf, isInside, linksUnder, megabytes } from './tree.ts'

const REPO = resolve(import.meta.dirname, '..', '..')
const OUT = join(REPO, 'dist', 'package')
const APP = join(OUT, 'app')
const MODULES = join(APP, 'node_modules')
const RUNTIME_OUT = join(MODULES, 'hobkin')
const BUN_OUT = join(OUT, 'bun', 'bin', 'bun')
const LINUX = process.platform === 'linux'
/** The host's entry. Every other file it loads is found from here. */
const ENTRY = 'host/src/main.ts'
/** Keep both original files for a later, private frozen installation, even when the stage omits the agent. */
const RUNTIME_PARTS = ['src', 'package.json', 'bun.lock']
type PackageLock = { packages: Record<string, unknown> }
declare const Bun: { JSONC: { parse(text: string): PackageLock } }
/** What Bun leaves in node_modules for itself. Nothing reads it at run time, and `.bin` holds links. */
const BUN_BOOKKEEPING = ['.bin', '.bun']

const readJson = <Value>(path: string): Value => JSON.parse(readFileSync(path, 'utf8')) as Value
const isFile = (path: string) => statSync(path, { throwIfNoEntry: false })?.isFile() ?? false

function run(command: string, args: readonly string[], options: SpawnSyncOptions = {}): { stdout: string; stderr: string } {
  const result = spawnSync(command, args, { encoding: 'utf8', ...options })
  if (result.error) throw result.error
  const stdout = String(result.stdout ?? '')
  const stderr = String(result.stderr ?? '')
  if (result.status !== 0) throw Error(`${command} ${args.join(' ')} failed with ${result.status}:\n${(stderr || stdout).trim()}`)
  return { stdout, stderr }
}

/** A path a source names, from the client's root. The root itself is ''. */
function fromFile(file: string, specifier: string): string {
  const joined = posix.normalize(posix.join(posix.dirname(file), specifier))
  return joined === '.' || joined === './' ? '' : joined
}

/** The package.json Bun reads for a file's module type and `#` imports: the nearest one above it in the client. */
function nearestManifest(client: string, file: string): string {
  for (let folder = posix.dirname(file); folder !== '.'; folder = posix.dirname(folder)) {
    if (isFile(join(client, folder, 'package.json'))) return `${folder}/package.json`
  }
  return 'package.json'
}

interface HostFiles {
  /** Paths, from the client's root, of the modules the host loads and the files they read. */
  files: string[]
  /** The packages the host imports by name, other than Hobkin. */
  packages: string[]
}

/**
 * Follows the host's imports from its entry, and every file its modules name next to themselves, so only what it
 * loads or reads is staged. Anything it cannot account for stops the stage.
 */
export function hostFiles(client: string, runtime: string): HostFiles {
  const files = new Set<string>()
  const packages = new Set<string>()
  const problems: string[] = []
  const queue: string[] = []
  const load = (path: string, from: string) => {
    if (path.startsWith('../') || path.split('/').includes('node_modules')) problems.push(`${from} imports ${path}, outside the host's own files`)
    else if (!files.has(path)) {
      files.add(path)
      queue.push(path)
    }
  }
  const bare = (specifier: string, from: string) => {
    const name = packageNameOf(specifier)
    if (name !== 'hobkin') return void packages.add(name)
    const inner = specifier.slice('hobkin/'.length)
    if (!RUNTIME_PARTS.includes(inner.split('/')[0]!)) problems.push(`${from} uses ${specifier}, outside the parts of Hobkin that are staged (${RUNTIME_PARTS.join(', ')})`)
    else if (!existsSync(join(runtime, inner))) problems.push(`${from} uses ${specifier}, which Hobkin's files do not have`)
  }

  load(ENTRY, 'the entry')
  // The host finds each integration's manifest and host part by listing the folder, so no import leads to them.
  const integrations = join(client, 'integrations')
  const listed = existsSync(integrations) ? readdirSync(integrations, { recursive: true }).map((path) => String(path).split(sep).join('/')) : []
  for (const path of integrationEntries(listed)) load(path, 'the integrations folder')
  while (queue.length) {
    const file = queue.shift()!
    if (!isFile(join(client, file))) {
      problems.push(`${file} is loaded or read by the host, but it is not a file in the client`)
      continue
    }
    const manifest = nearestManifest(client, file)
    // The root package.json is written by the stage. A nested one is staged as it is, since Bun reads it for this file.
    if (manifest !== 'package.json') files.add(manifest)
    if (!/\.(ts|mts|mjs|js)$/.test(file)) continue

    const references = referencesIn(readFileSync(join(client, file), 'utf8'))
    for (const specifier of references.modules) {
      if (isBuiltin(specifier)) continue
      if (specifier.startsWith('.')) load(fromFile(file, specifier), file)
      else if (specifier.startsWith('#')) {
        const mapped = mapImport(specifier, readJson<RootPackage>(join(client, manifest)).imports)
        if (mapped) load(fromFile(manifest, mapped), file)
        else problems.push(`${file} imports ${specifier}, which ${manifest} does not map`)
      } else bare(specifier, file)
    }
    for (const url of references.urls) {
      const target = classifyTarget(fromFile(file, url))
      if (target.kind === 'code' || target.kind === 'data') load(target.path, file)
      else if (target.kind === 'folder') target.files.forEach((path) => load(path, file))
      else if (target.kind === 'problem') problems.push(`${file} reads ${url}, but ${target.why}`)
    }
    for (const specifier of references.resolved) bare(specifier, file)
    for (const call of references.computed) {
      // Pi's entries are resolved inside the separately frozen runtime tree. Reviewed integrations
      // may resolve dependencies already in the staged host, never additional checkout packages.
      if (file === 'host/src/pi.ts' && call === 'name, hobkinManifest') continue
      if (file === 'host/src/reviewed-imports.ts' && call === 'name') continue
      problems.push(`${file} computes a path the stage cannot follow: ${call}`)
    }
  }
  if (problems.length) throw Error(`The host's files could not all be accounted for:\n- ${problems.join('\n- ')}`)
  return { files: [...files].sort(), packages: [...packages].sort() }
}

/** Moves a folder into place, copying when the temporary folder is on another volume. */
function moveFolder(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true })
  try {
    renameSync(from, to)
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
    cpSync(from, to, { recursive: true, verbatimSymlinks: true })
  }
}

/**
 * Installs a node_modules tree in a temporary folder outside the repository, so Bun never sees the repository's own
 * workspace, then moves it into place. The hoisted linker makes a plain tree of folders, not links into the store.
 */
function installTree(target: string, files: Readonly<Record<string, string>>, frozen: boolean, what: string): void {
  const temporary = mkdtempSync(join(tmpdir(), 'hobkin-stage-'))
  try {
    for (const [name, text] of Object.entries(files)) writeFileSync(join(temporary, name), text)
    try {
      // The lockfile is the committed one whose packages are already in the store. Bun's supply-chain check would
      // read registry metadata the offline cache does not keep, so the stage trusts the lockfile instead.
      const flags = ['--ignore-scripts', '--linker=hoisted']
      if (!frozen) {
        // A fresh Linux checkout has the packages in its store, but not the registry metadata this step reads.
        run(process.execPath, ['install', '--lockfile-only', LINUX ? '--prefer-offline' : '--offline', ...flags], { cwd: temporary })
        const original = Bun.JSONC.parse(files['bun.lock']!)
        const reduced = Bun.JSONC.parse(readFileSync(join(temporary, 'bun.lock'), 'utf8'))
        assertLockedSubset(original.packages, reduced.packages)
      }
      run(process.execPath, ['install', '--production', '--frozen-lockfile', '--offline', ...flags], { cwd: temporary })
    } catch (error) {
      throw Error(`Bun could not install ${what} from the store offline. No package was fetched from the network.\n${(error as Error).message}`)
    }
    moveFolder(join(temporary, 'node_modules'), target)
  } finally {
    rmSync(temporary, { recursive: true, force: true })
  }
}

/** Removes what Bun keeps for itself: the bookkeeping at the top, and every `.bin` folder of links below. */
function dropBookkeeping(modules: string): void {
  for (const name of BUN_BOOKKEEPING) rmSync(join(modules, name), { recursive: true, force: true })
  const bins = [...entriesUnder(modules)].filter(({ path, stat }) => stat.isDirectory() && basename(path) === '.bin').map(({ path }) => path)
  for (const bin of bins) rmSync(bin, { recursive: true, force: true })
}

const versionIn = (folder: string): string => readJson<{ version: string }>(join(folder, 'package.json')).version

/**
 * The host's own packages, as the client's lockfile resolves them, as a plain tree. Staged from this working tree,
 * they must be the versions installed in the repository now. Staged from an archive, its lockfile rules, and a
 * difference from what this repository has installed is only reported.
 */
function stageHostPackages(client: string, root: RootPackage, packages: readonly string[]): Record<string, string> {
  const undeclared = undeclaredPackages(packages, root)
  if (undeclared.length) throw Error(`The host imports ${undeclared.join(', ')}, which package.json does not list, so nothing pins a version.`)
  // The client's own specifiers and lockfile, so Bun keeps the versions it resolved for the client.
  const manifest = { name: root.name, version: root.version, private: true, type: root.type, dependencies: Object.fromEntries(packages.map((name) => [name, root.dependencies![name]])) }
  installTree(MODULES, { 'package.json': JSON.stringify(manifest, null, 2), 'bun.lock': readFileSync(join(client, 'bun.lock'), 'utf8') }, false, "the host's packages")
  const staged = Object.fromEntries(packages.map((name) => [name, versionIn(join(MODULES, name))]))
  for (const [name, version] of Object.entries(staged)) {
    const installed = join(REPO, 'node_modules', name)
    const here = isFile(join(installed, 'package.json')) ? versionIn(realpathSync(installed)) : null
    if (here === version) continue
    const words = `${name} was staged at ${version}, but this repository has ${here ?? 'nothing'} installed.`
    if (client === REPO) throw Error(words)
    console.warn(`warning: ${words}`)
  }
  return staged
}

/** Hobkin's files and the selected packages, always at the resolutions in its own lockfile. */
function stageRuntime(runtime: string, realRuntime: string, bundledPi: boolean): { version: string; packages: Record<string, string> } {
  for (const part of RUNTIME_PARTS) {
    cpSync(join(runtime, part), join(RUNTIME_OUT, part), { recursive: true, filter: (source) => basename(source) !== '.DS_Store' })
  }
  const manifest = readJson<{ version: string; dependencies?: Record<string, string>; peerDependencies?: Record<string, string> }>(join(RUNTIME_OUT, 'package.json'))
  const install = runtimeInstallManifest(manifest, bundledPi)
  const files = { 'package.json': JSON.stringify(install), 'bun.lock': readFileSync(join(RUNTIME_OUT, 'bun.lock'), 'utf8') }
  const modules = join(RUNTIME_OUT, 'node_modules')
  installTree(modules, files, bundledPi, "Hobkin's packages")
  if (!bundledPi) {
    // pi-ai's standalone CLI isn't part of its model API. Never edit a file hard-linked into Bun's store.
    for (const suffix of ['js', 'js.map', 'd.ts', 'd.ts.map']) rmSync(join(modules, '@earendil-works/pi-ai/dist', `cli.${suffix}`), { force: true })
  }

  const wanted = { ...install.dependencies, ...install.peerDependencies }
  const packages: Record<string, string> = {}
  for (const [name, range] of Object.entries(wanted)) {
    const folder = join(RUNTIME_OUT, 'node_modules', name)
    if (!isFile(join(folder, 'package.json'))) throw Error(`Hobkin needs ${name}, but its staged node_modules does not have it.`)
    packages[name] = versionIn(folder)
    if (/^\d+\.\d+\.\d+$/.test(range) && packages[name] !== range) throw Error(`Hobkin pins ${name} at ${range}, but ${packages[name]} was staged.`)
    // The checkout's own node_modules can drift from its lockfile. The stage follows the lockfile and says when they differ.
    const live = join(realRuntime, 'node_modules', name)
    if (isFile(join(live, 'package.json')) && versionIn(live) !== packages[name]) {
      console.warn(`warning: Hobkin's checkout has ${name} ${versionIn(live)} installed, but the lockfile resolves ${packages[name]}, which was staged.`)
    }
  }
  return { version: manifest.version, packages }
}

interface NativeCode {
  /** Machine code kept, all for the chip. On a Mac `sign.ts` signs each of them. */
  kept: string[]
  /** Machine code for another platform or the other chip, left out. */
  dropped: string[]
  /** Machine code for another platform outside a folder named for it, kept since no rule says nothing loads it. */
  unplaced: string[]
}

/**
 * Leaves out the packages' machine code for another platform or the other Mac chip, and proves what is left runs on
 * the chip: every Mach-O file, or ELF file on Linux, is built for it, and every package with native modules keeps one for it.
 */
function stageNativeCode(chip: Chip): NativeCode {
  const natives = [...entriesUnder(APP)]
    .filter(({ stat }) => stat.isFile())
    .map(({ path }) => ({ path: relative(APP, path), format: formatOf(path) }))
    .filter((native): native is { path: string; format: BinaryFormat } => native.format !== null)
  const owner = (path: string) => path.split('/native/')[0]!.split('/prebuilds/')[0]!
  const owners = new Set(natives.filter(({ path }) => path.endsWith('.node')).map(({ path }) => owner(path)))
  const code: NativeCode = { kept: [], dropped: [], unplaced: [] }
  for (const { path, format } of natives) {
    if (foreignPlatformFolder(path, chip, LINUX ? 'linux' : 'darwin')) {
      rmSync(join(APP, path))
      code.dropped.push(path)
    } else if (LINUX && format === 'elf') {
      const described = run('file', ['-b', join(APP, path)]).stdout
      if (!elfForChip(described, chip)) throw Error(`${path} is not built for ${chip}: ${described.trim()}`)
      code.kept.push(path)
    } else if (!LINUX && format === 'mach-o') {
      const archs = run('lipo', ['-archs', join(APP, path)]).stdout
      if (!coversChip(archs, chip)) throw Error(`${path} is built for ${archs.trim()}, not for ${chip}, and no platform folder says it may be left out.`)
      code.kept.push(path)
    } else code.unplaced.push(path)
  }
  for (const name of owners) {
    if (!code.kept.some((path) => path.endsWith('.node') && owner(path) === name)) throw Error(`${name} has native modules, but none built for ${chip}.`)
  }
  return code
}

/** The official Bun binary for the chip, copied alone, once it proves to be a standalone official build. */
function stageBun(source: string, chip: Chip): string {
  if (LINUX) {
    const described = run('file', ['-b', source]).stdout
    if (!elfForChip(described, chip)) throw Error(`The Bun binary ${source} is not built for ${chip}: ${described.trim()}`)
  } else {
    const signature = spawnSync('codesign', ['-dv', '--verbose=2', source], { encoding: 'utf8' })
    const problems = bunBinaryProblems(
      {
        file: run('file', [source]).stdout,
        libraries: run('otool', ['-L', source]).stdout,
        // codesign describes a signature on stderr.
        signature: `${signature.stdout}${signature.stderr}`,
      },
      chip,
    )
    if (problems.length) throw Error(`The Bun binary ${source} cannot be carried in the app:\n- ${problems.join('\n- ')}`)
  }
  mkdirSync(dirname(BUN_OUT), { recursive: true })
  copyFileSync(source, BUN_OUT)
  chmodSync(BUN_OUT, 0o755)
  if (!LINUX) run('codesign', ['--verify', '--strict', BUN_OUT])
  return run(BUN_OUT, ['--version']).stdout.trim().replace(/^v/, '')
}

/** The commit a part was staged from: the one the caller named for an archive, or the checkout's own and how far it has moved. */
function stagedCommit(checkout: string, given: StagedFrom | null): StagedCommit {
  if (given) return { commit: given.commit, source: 'archive', uncommittedFiles: null }
  // Without optional locks, git status never rewrites the checkout's index while another session works in it.
  const git = (args: string[]) => run('git', ['-C', checkout, ...args], { env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' } }).stdout
  return {
    commit: git(['rev-parse', 'HEAD']).trim(),
    source: 'checkout',
    uncommittedFiles: git(['status', '--porcelain', '--untracked-files=all']).split('\n').filter(Boolean).length,
  }
}

/** A folder to stage from, which must hold what the stage copies and must not be inside what the stage deletes. */
function sourceFolder(given: StagedFrom | null, fallback: string, needs: readonly string[], flag: string): string {
  const folder = given ? realpathSync(resolve(given.dir)) : fallback
  if (isInside(OUT, folder)) throw Error(`${flag} ${folder} is inside ${relative(REPO, OUT)}, which the stage deletes first.`)
  const missing = needs.filter((part) => !existsSync(join(folder, part)))
  if (missing.length) throw Error(`${given ? `${flag} ${folder}` : folder} has no ${missing.join(', ')}.`)
  return folder
}

const shortCommit = ({ commit, source, uncommittedFiles }: StagedCommit) =>
  source === 'archive' ? `${commit} (archive)` : `${commit.slice(0, 7)} (checkout, ${uncommittedFiles} uncommitted files)`

function stage(args: readonly string[]): void {
  const options = stageArguments(args, LINUX ? [process.arch === 'arm64' ? 'aarch64' : 'x86_64'] : undefined)
  const bundledPi = bundlePi()
  const createdAt = options.time ?? new Date().toISOString()
  const realRuntime = realpathSync(join(REPO, 'node_modules', 'hobkin'))
  const client = sourceFolder(options.client, REPO, ['package.json', 'bun.lock', ENTRY], '--client')
  const runtime = sourceFolder(options.runtime, realRuntime, RUNTIME_PARTS, '--runtime')
  const bunSource = realpathSync(options.bun ?? process.execPath)
  const appCommit = stagedCommit(REPO, options.client)
  const runtimeCommit = stagedCommit(realRuntime, options.runtime)

  rmSync(OUT, { recursive: true, force: true })
  mkdirSync(APP, { recursive: true })

  const root = readJson<RootPackage>(join(client, 'package.json'))
  const { files, packages } = hostFiles(client, runtime)
  for (const file of files) {
    mkdirSync(dirname(join(APP, file)), { recursive: true })
    copyFileSync(join(client, file), join(APP, file))
  }
  const hostVersions = stageHostPackages(client, root, packages)
  const hobkin = stageRuntime(runtime, realRuntime, bundledPi)
  writeFileSync(join(APP, 'package.json'), `${JSON.stringify(appPackage(root, { ...hostVersions, hobkin: hobkin.version }), null, 2)}\n`)

  dropBookkeeping(MODULES)
  dropBookkeeping(join(RUNTIME_OUT, 'node_modules'))
  if (!bundledPi) {
    for (const { path } of entriesUnder(APP)) {
      if (unexpectedPiArtifact(path)) throw Error(`Unexpected Pi artifact in the default stage: ${relative(APP, path)}`)
    }
  }
  const links = linksUnder(OUT)
  if (links.length) throw Error(`The staged tree still holds links:\n- ${links.join('\n- ')}`)
  const natives = stageNativeCode(options.chip)

  const bunVersion = stageBun(bunSource, options.chip)
  if (bunVersion !== root.engines?.bun) throw Error(`Expected Bun ${root.engines?.bun}, got ${bunVersion}.`)
  const sizes = { app: bytesUnder(APP), bun: bytesUnder(join(OUT, 'bun')) }
  const manifest = packageManifest({
    createdAt,
    app: { name: root.name, version: root.version, ...appCommit },
    runtime: { name: 'hobkin', version: hobkin.version, ...runtimeCommit },
    bun: { version: bunVersion },
    chip: options.chip,
    bundledPi,
    sizes,
  })
  writeFileSync(join(OUT, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)

  const modules = bytesUnder(MODULES)
  const runtimeAll = bytesUnder(RUNTIME_OUT)
  const runtimeModules = bytesUnder(join(RUNTIME_OUT, 'node_modules'))
  const parts: [string, number, string][] = [
    [`host files (${files.length})`, sizes.app - modules, ''],
    ['host packages', modules - runtimeAll, Object.entries(hostVersions).map(([name, version]) => `${name}@${version}`).join(' ')],
    ['Hobkin code', runtimeAll - runtimeModules, ''],
    ['Hobkin packages', runtimeModules, Object.entries(hobkin.packages).map(([name, version]) => `${name}@${version}`).join(' ')],
    ['bun', sizes.bun, ''],
    ['total', sizes.app + sizes.bun, ''],
  ]
  console.log(`Staged ${relative(REPO, OUT)} for ${root.name} ${root.version} on ${options.chip} at ${shortCommit(manifest.app)}, Hobkin ${hobkin.version} at ${shortCommit(manifest.runtime)}, Bun ${bunVersion}.`)
  for (const [name, bytes, detail] of parts) console.log(`  ${name.padEnd(24)} ${megabytes(bytes).padStart(9)}  ${detail}`.trimEnd())
  console.log(`  machine code for ${options.chip}: bun/bin/bun${natives.kept.map((path) => `, app/${path}`).join('')}`)
  console.log(`  left out, for another platform or chip: ${natives.dropped.map((path) => `app/${path}`).join(', ') || 'nothing'}`)
  if (natives.unplaced.length) console.warn(`warning: machine code for another platform outside a platform folder, kept: ${natives.unplaced.join(', ')}`)
  console.log(`  client files from ${client}`)
  console.log(`  Hobkin files from ${runtime}`)
  console.log(`  Bun from ${bunSource}`)
}

if (import.meta.main) {
  try {
    stage(process.argv.slice(2))
  } catch (error) {
    // Neither a half-staged tree nor an older one may reach the app build after a stage that failed.
    rmSync(OUT, { recursive: true, force: true })
    console.error(`stage: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
