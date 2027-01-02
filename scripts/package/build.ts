/**
 * Builds the Mac app for one chip from one commit, signed with a Developer ID, notarized and stapled:
 *
 *   bun scripts/package/build.ts --chip aarch64 --commit <sha> [--work <folder, dist/build.noindex by default>]
 *
 * HOBKIN_BUNDLE_PI=1 opts into carrying Pi's coding agent and CLI in the app. By default both are absent.
 * From the environment, never printed:
 *   APPLE_SIGNING_IDENTITY        "Developer ID Application: <name> (<team id>)", or - for an ad hoc proof run
 *   APPLE_API_KEY, APPLE_API_ISSUER, APPLE_API_KEY_PATH
 *                                 an App Store Connect API key (recommended), or
 *   APPLE_ID, APPLE_PASSWORD, APPLE_TEAM_ID
 *                                 an Apple ID with an app-specific password
 *   TAURI_SIGNING_PRIVATE_KEY     the updater key file's path, or its content
 *
 * The commit is exported with `git archive` and built with its own scripts, so the working folder never reaches a
 * release: install its packages from the store, obtain the pinned Bun and verify its
 * signature, architecture and version, stage, sign every Mach-O file, check the stage runs alone, `tauri build` (which signs the app,
 * notarizes and staples it, and makes the DMG and the updater archive from the stapled app), check every Mach-O file
 * in the app, the updater archive and its signature, open the app on a throwaway home, notarize and staple the DMG,
 * and check what Gatekeeper says. Only then are the DMG and the archive copied to dist/built/<chip>, where
 * `release.ts` finds them.
 *
 * An ad hoc identity runs every step but notarization, and then stops with what notarization is missing. Nothing it
 * signed is ever sent to Apple, and nothing of it reaches dist/built.
 */
import { spawn, spawnSync, type SpawnSyncOptions } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { join, relative, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

import { binaryUserPathProblems } from './check.ts'
import { clearCodegenAssets, verifyCodegenAssets } from './codegen-assets.ts'
import { BUILD_CHIPS, isBuildChip, type Chip } from './feed.ts'
import { assertPiMode, bundlePi, verifyPiForBuild } from './pi.ts'
import { describeSignature, signatureSummary } from './sign.ts'
import { notarizationVerdict, notarytoolCredentials, releaseSigning, signatureProblems, type NotaryAuth, type ReleaseSigning } from './signing.ts'
import { isInside, machOFilesUnder } from './tree.ts'
import { updaterSignatureProblems } from './updater-signature.ts'

const REPO = resolve(import.meta.dirname, '..', '..')
const USAGE = 'Usage: bun scripts/package/build.ts --chip aarch64 --commit <sha> [--work <folder>]'
const NOTARY_VARS = ['APPLE_API_KEY', 'APPLE_API_ISSUER', 'APPLE_API_KEY_PATH', 'APPLE_ID', 'APPLE_PASSWORD', 'APPLE_TEAM_ID']
const SECRET_VARS = ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD', 'APPLE_CERTIFICATE', 'APPLE_CERTIFICATE_PASSWORD']
// CI suppresses prompts but also skips Finder's DMG layout unless Tauri is told to keep it.
const MAC_BUNDLE_ENV = { CI: 'true', TAURI_BUNDLER_DMG_IGNORE_CI: 'true' } as const
const OPEN_MS = 90_000
const STOP_MS = 15_000

/** Where builds work unless --work says otherwise. Spotlight skips a folder named .noindex, and would index every export's node_modules. */
const WORK = join(REPO, 'dist', 'build.noindex')

class Stop extends Error {}

/** A path as the report shows it: from the repository when it is inside it. */
const shown = (path: string) => (isInside(REPO, path) ? relative(REPO, path) : path)

/** Runs a program and returns what it printed. A failure names the label, never the arguments, which may hold secrets. */
function run(label: string, command: string, args: readonly string[], options: SpawnSyncOptions = {}): string {
  const result = spawnSync(command, args, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, ...options })
  if (result.error) throw new Stop(`${label} could not start: ${result.error.message}`)
  const printed = `${String(result.stdout ?? '')}${String(result.stderr ?? '')}`
  if (result.status !== 0) throw new Stop(`${label} failed with ${result.status}:\n${printed.trim()}`)
  return printed
}

/** Runs a long step with its output shown as it comes. */
function step(label: string, command: string, args: readonly string[], options: SpawnSyncOptions = {}): void {
  console.log(`\n== ${label}`)
  const result = spawnSync(command, args, { stdio: 'inherit', ...options })
  if (result.error) throw new Stop(`${label} could not start: ${result.error.message}`)
  if (result.status !== 0) throw new Stop(`${label} failed with ${result.status}.`)
}

export function buildArguments(args: readonly string[]): { chip: Chip; commit: string; work: string } {
  const values = new Map<string, string>()
  for (let index = 0; index < args.length; index += 2) {
    const [flag, value] = [args[index]!, args[index + 1]]
    if (!['--chip', '--commit', '--work'].includes(flag)) throw new Stop(`Unknown option: ${flag}\n${USAGE}`)
    if (!value || value.startsWith('--')) throw new Stop(`${flag} needs a value.\n${USAGE}`)
    values.set(flag, value)
  }
  const chip = values.get('--chip')
  const commit = values.get('--commit')
  if (!isBuildChip(chip)) throw new Stop(`--chip is ${BUILD_CHIPS.join(' or ')}.\n${USAGE}`)
  if (!commit) throw new Stop(`--commit names the commit to build.\n${USAGE}`)
  return { chip, commit, work: resolve(values.get('--work') ?? WORK) }
}

/** What must be in place before anything is built, so a missing credential never costs a whole build. */
function preflight(signing: ReleaseSigning, triple: string): void {
  const problems: string[] = []
  if (!signing.identity) problems.push(...signing.problems)
  else if (!signing.adHoc) {
    problems.push(...signing.problems)
    const identities = run('security find-identity', 'security', ['find-identity', '-v', '-p', 'codesigning'])
    if (!identities.includes(signing.identity)) problems.push('APPLE_SIGNING_IDENTITY is not among the valid code signing identities `security find-identity -v -p codesigning` lists.')
    if (signing.notary?.route === 'api-key' && !existsSync(signing.notary.keyPath)) problems.push('APPLE_API_KEY_PATH names no file.')
  }
  if (!process.env.TAURI_SIGNING_PRIVATE_KEY) problems.push("TAURI_SIGNING_PRIVATE_KEY is not set: the updater key file's path, or its content. Without it no installed app could take the update.")
  if (spawnSync('cargo', ['--version']).status !== 0) problems.push('cargo is not on the PATH. Run `. "$HOME/.cargo/env"` first.')
  else if (!run('rustup target list', 'rustup', ['target', 'list', '--installed']).split('\n').includes(triple)) problems.push(`Rust has no ${triple} target. Run \`rustup target add ${triple}\`.`)
  if (problems.length) throw new Stop(`Nothing was built:\n- ${problems.join('\n- ')}`)
}

/** The commit's files, exported with git archive into a fresh folder. */
function exportCommit(commit: string, work: string, env: NodeJS.ProcessEnv): string {
  const source = join(work, commit, 'src')
  rmSync(join(work, commit), { recursive: true, force: true })
  mkdirSync(source, { recursive: true })
  const tar = join(work, commit, 'src.tar')
  run('git archive', 'git', ['-C', REPO, 'archive', '--format=tar', '-o', tar, commit], { env })
  run('tar', '/usr/bin/tar', ['-xf', tar, '-C', source], { env })
  rmSync(tar)
  return source
}

/** Download the pinned official Bun archive. Stage also checks the Developer ID, architecture and version. */
async function officialBun(source: string, chip: Chip, work: string): Promise<string> {
  const { engines } = JSON.parse(readFileSync(join(source, 'package.json'), 'utf8'))
  const version = engines?.bun
  if (!version || !/^\d+\.\d+\.\d+$/.test(version)) throw new Stop('Expected an exact Bun pin.')
  const name = 'bun-darwin-' + (chip === 'aarch64' ? 'aarch64' : 'x64')
  const folder = join(work, 'bun', version, name)
  const binary = join(folder, 'bun')
  if (existsSync(binary)) return binary
  const fetched = async (url: string) => {
    const response = await fetch(url, { signal: AbortSignal.timeout(600_000) })
    if (!response.ok) throw new Stop(`HTTP ${response.status} fetching ${url}`)
    return response
  }
  const registry = `https://registry.npmjs.org/@oven/${name}`
  const { dist } = await (await fetched(`${registry}/${version}`)).json() as { dist: { integrity: string } }
  const archive = Buffer.from(await (await fetched(`${registry}/-/${name}-${version}.tgz`)).arrayBuffer())
  if ('sha512-' + createHash('sha512').update(archive).digest('base64') !== dist.integrity) throw new Stop('Bun tarball integrity mismatch.')
  mkdirSync(folder, { recursive: true })
  const temp = mkdtempSync(join(folder, 'unpack-'))
  try {
    writeFileSync(join(temp, 'bun.tgz'), archive)
    run('tar', '/usr/bin/tar', ['-xzf', join(temp, 'bun.tgz'), '-C', temp, 'package/bin/bun'])
    renameSync(join(temp, 'package/bin/bun'), binary)
  } finally {
    rmSync(temp, { recursive: true, force: true })
  }
  return binary
}

/** The environment without any secret: what every step but `tauri build` gets. */
function withoutSecrets(parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...parent }
  for (const name of [...SECRET_VARS, ...NOTARY_VARS]) delete env[name]
  return env
}

/** Appends `--remap-path-prefix` flags so release binaries never embed the building Mac's home, Cargo or checkout paths. */
export function remappedRustflags(parent: NodeJS.ProcessEnv = process.env, source?: string): string {
  const home = parent.HOME || homedir()
  const cargoHome = parent.CARGO_HOME || join(home, '.cargo')
  // rustc matches `--remap-path-prefix` in reverse order, so put the broad home prefix before the more specific prefixes.
  const flags = [
    ...(parent.RUSTFLAGS?.trim() ? [parent.RUSTFLAGS.trim()] : []),
    `--remap-path-prefix=${home}=/home`,
    `--remap-path-prefix=${cargoHome}=/cargo`,
    ...(source ? [`--remap-path-prefix=${source}=/src`] : []),
  ]
  return flags.join(' ')
}

/** The environment `tauri build` gets: the identity, the updater key, and the chosen notary route only, never for an ad hoc build. */
export function tauriEnvironment(signing: ReleaseSigning, work: string, source?: string, parent: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  // A certificate in the environment would make Tauri sign from a keychain of its own, apart from the staged files'.
  const env: NodeJS.ProcessEnv = {
    ...withoutSecrets(parent),
    ...MAC_BUNDLE_ENV,
    CARGO_TARGET_DIR: join(work, 'target'),
    APPLE_SIGNING_IDENTITY: signing.identity!,
    RUSTFLAGS: remappedRustflags(parent, source),
  }
  for (const name of ['TAURI_SIGNING_PRIVATE_KEY', 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD']) if (parent[name] !== undefined) env[name] = parent[name]
  const notary = signing.notary
  if (notary?.route === 'api-key') Object.assign(env, { APPLE_API_KEY: notary.keyId, APPLE_API_ISSUER: notary.issuer, APPLE_API_KEY_PATH: notary.keyPath })
  if (notary?.route === 'apple-id') Object.assign(env, { APPLE_ID: notary.appleId, APPLE_PASSWORD: notary.password, APPLE_TEAM_ID: notary.teamId })
  return env
}

interface Bundle {
  version: string
  app: string
  dmg: string
  archive: string
  signature: string
}

function bundleOf(work: string, triple: string, chip: Chip, kind: BuildMode['kind']): Bundle {
  const folder = join(work, 'target', triple, 'release', 'bundle')
  const app = join(folder, 'macos', 'hobkin.app')
  const version = run('plutil', 'plutil', ['-extract', 'CFBundleShortVersionString', 'raw', join(app, 'Contents', 'Info.plist')]).trim()
  const bundle = {
    version,
    app,
    dmg: join(folder, 'dmg', `hobkin_${version}_${chip === 'x86_64' ? 'x64' : 'aarch64'}.dmg`),
    archive: join(folder, 'macos', 'hobkin.app.tar.gz'),
    signature: join(folder, 'macos', 'hobkin.app.tar.gz.sig'),
  }
  const expected = kind === 'qa' ? [bundle.dmg] : [bundle.dmg, bundle.archive, bundle.signature]
  for (const file of expected) if (!existsSync(file)) throw new Stop(`The build made no ${file}.`)
  return bundle
}

const cdHash = (app: string) => /^CDHash=(\w+)$/m.exec(run('codesign -dvvv', 'codesign', ['-dvvv', app]))?.[1] ?? null

/** Every Mach-O file in the app is signed as a notarized release needs, and the bundle verifies as a whole. */
function checkSignatures(app: string, identity: string): void {
  console.log(`\n== Mach-O files in ${shown(app)}`)
  const problems: string[] = []
  for (const path of machOFilesUnder(app)) {
    const description = describeSignature(join(app, path))
    console.log(`  ${path}  ${signatureSummary(description)}`)
    problems.push(...signatureProblems(description, identity).map((problem) => `${path}: ${problem}`))
  }
  console.log('\n== codesign --verify --deep --strict --verbose=2')
  const verified = spawnSync('codesign', ['--verify', '--deep', '--strict', '--verbose=2', app], { encoding: 'utf8' })
  console.log(`${verified.stdout}${verified.stderr}`.trim())
  if (verified.status !== 0) problems.push('the app does not verify')
  if (problems.length) throw new Stop(`The app is not signed as a notarized release needs:\n- ${problems.join('\n- ')}`)
}

/** The updater archive holds this very app, and its signature is one the release's public key accepts. */
function checkUpdaterArchive(bundle: Bundle, source: string, stapled: boolean): void {
  console.log('\n== updater archive')
  const config = JSON.parse(readFileSync(join(source, 'scripts', 'package', 'tauri.release.conf.json'), 'utf8')) as { plugins: { updater: { pubkey: string } } }
  const problems = updaterSignatureProblems(readFileSync(bundle.archive), readFileSync(bundle.signature, 'utf8'), config.plugins.updater.pubkey, bundle.version)
  const unpacked = mkdtempSync(join(tmpdir(), 'hobkin-archive-'))
  try {
    run('tar', '/usr/bin/tar', ['-xzf', bundle.archive, '-C', unpacked])
    const inner = join(unpacked, 'hobkin.app')
    if (spawnSync('codesign', ['--verify', '--deep', '--strict', inner]).status !== 0) problems.push("the archive's app does not verify")
    if (cdHash(inner) !== cdHash(bundle.app)) problems.push("the archive's app is not the app that was signed")
    if (stapled) {
      const validated = spawnSync('xcrun', ['stapler', 'validate', inner], { encoding: 'utf8' })
      console.log(`  stapler validate (archive's app): ${`${validated.stdout}${validated.stderr}`.trim()}`)
      if (validated.status !== 0) problems.push("the archive's app has no stapled ticket")
    }
  } finally {
    rmSync(unpacked, { recursive: true, force: true })
  }
  if (problems.length) throw new Stop(`The updater archive cannot go out:\n- ${problems.join('\n- ')}`)
  console.log(`  ${shown(bundle.archive)}: the app inside is the signed one (CDHash ${cdHash(bundle.app)}), and its signature matches the release config's public key`)
}

const answers = (port: number) =>
  new Promise<boolean>((done) => {
    const socket = connect({ host: '127.0.0.1', port }, () => {
      socket.end()
      done(true)
    })
    socket.on('error', () => done(false))
  })

const record = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

export function lockedConsole(users: unknown, uid: number | undefined): boolean {
  return uid !== undefined && Array.isArray(users) && users.some(user => record(user) &&
    user.kCGSSessionUserIDKey === uid && user.kCGSSessionOnConsoleKey === true &&
    user.kCGSessionLoginDoneKey === true && user.CGSSessionScreenIsLocked === true)
}

/** A missing or ambiguous system report leaves the normal visible-window check mandatory. */
function lockedDesktop(): boolean {
  try {
    const registry = spawnSync('/usr/sbin/ioreg', ['-n', 'Root', '-d', '1', '-a'], { timeout: 3000 })
    if (registry.status !== 0) return false
    const users = spawnSync('/usr/bin/plutil', ['-extract', 'IOConsoleUsers', 'json', '-o', '-', '-'],
      { input: registry.stdout, encoding: 'utf8', timeout: 3000 })
    return users.status === 0 && lockedConsole(JSON.parse(users.stdout), process.getuid?.())
  } catch { return false }
}

export function checkedSetupStep(result: unknown, locked: boolean): string | null {
  if (!record(result)) return null
  if (locked && Object.keys(result).length === 2 && result.mounted === 'hello' && result.visible === false) {
    return 'hello (mounted behind lock screen)'
  }
  const view = result.view
  if (result.ok !== true || !record(view) || view.screen !== 'setup' || view.overlay !== 'setup' || view.visible !== true) return null
  const setup = view.setupControls
  return record(setup) && setup.op === 'status' && setup.step === 'hello' && setup.line === 0 &&
    (setup.effect === 'opening' || setup.effect === 'inspected') ? 'hello' : null
}

async function probeSetupWindow(port: number, token: string, home: string, challenge?: string): Promise<string | null> {
  try {
    const response = await fetch(`http://127.0.0.1:${port}/ui/run`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'application/json',
        'x-hobkin-home': encodeURIComponent(home),
        ...(challenge ? { 'x-hobkin-mount-probe': challenge } : {}),
      },
      body: JSON.stringify({ v: 1, action: { kind: 'setup-controls-window', op: 'status' } }),
      signal: AbortSignal.timeout(3_000),
    })
    if (!response.ok) return null
    return checkedSetupStep(await response.json(), Boolean(challenge))
  } catch {
    return null
  }
}

/** Only this temporary user's own .hobkin qualifies for the signed-out desktop setup check. */
export function releaseCheckEnvironment(trial: string) {
  const user = join(trial, 'user')
  return {
    HOME: user,
    CFFIXED_USER_HOME: user,
    HOBKIN_CLIENT_HOME: join(user, '.hobkin'),
    PI_CODING_AGENT_DIR: join(trial, 'pi'),
    PATH: '/usr/bin:/bin:/usr/sbin:/sbin',
  }
}

/**
 * Opens the built app on a throwaway HOME, Hobkin home and Pi folder, and waits for both the host it starts (on the
 * Bun in the app, listening on a port of its own) and the WebView window to load its assets and connect to the host.
 * Then quits the app and waits for the host to go with it.
 */
async function openApp(app: string): Promise<void> {
  console.log('\n== opening the app on a throwaway home')
  const trial = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-open-check-')))
  const env = releaseCheckEnvironment(trial)
  const home = env.HOBKIN_CLIENT_HOME
  for (const folder of [env.HOME, home, env.PI_CODING_AGENT_DIR]) mkdirSync(folder, { mode: 0o700 })
  const carried = join(app, 'Contents', 'Resources', 'bun', 'bin', 'bun')
  const challenge = lockedDesktop() ? randomUUID() : undefined
  const child = spawn(join(app, 'Contents', 'MacOS', 'hobkin'), [], {
    env: challenge ? { ...env, HOBKIN_BUILD_MOUNT_PROBE: challenge } : env,
    stdio: 'ignore',
  })
  const exited = new Promise<void>((done) => child.on('exit', () => done()))
  let host: { pid: number; port: number; token: string } | null = null
  let windowStep: string | null = null
  try {
    const deadline = Date.now() + OPEN_MS
    while (Date.now() < deadline && !host) {
      await delay(250)
      try {
        const saved = JSON.parse(readFileSync(join(home, 'client', 'host.json'), 'utf8')) as { pid?: number; port?: number; token?: string }
        if (Number.isInteger(saved.pid) && Number.isInteger(saved.port) && typeof saved.token === 'string' && saved.token && (await answers(saved.port!))) {
          host = { pid: saved.pid!, port: saved.port!, token: saved.token }
        }
      } catch {
        // Not written yet.
      }
    }
    if (!host) throw new Stop(`The app started no host on its throwaway home within ${OPEN_MS / 1000} seconds.`)
    const command = spawnSync('ps', ['-o', 'command=', '-p', String(host.pid)], { encoding: 'utf8' }).stdout.trim()
    if (!command.startsWith(`${carried} host/src/main.ts`)) throw new Stop(`The app's host runs ${command}, not the Bun in the app.`)
    console.log(`  host pid ${host.pid} on port ${host.port}: ${command.replaceAll(app, '<app>').replaceAll(trial, '<trial>')}`)
    const canonicalHome = realpathSync(home)
    while (Date.now() < deadline && !windowStep) {
      windowStep = await probeSetupWindow(host.port, host.token, canonicalHome, challenge)
      if (!windowStep) await delay(250)
    }
    if (!windowStep) throw new Stop(`The app did not confirm its mounted welcome screen within ${OPEN_MS / 1000} seconds (check the host, UI assets and window startup).`)
    console.log(`  window connected cleanly (setup step: ${windowStep})`)
  } finally {
    child.kill('SIGTERM')
    await Promise.race([exited, delay(STOP_MS)])
    child.kill('SIGKILL')
    if (host) {
      const deadline = Date.now() + STOP_MS
      while (Date.now() < deadline && spawnSync('kill', ['-0', String(host.pid)]).status === 0) await delay(250)
      if (spawnSync('kill', ['-0', String(host.pid)]).status === 0) {
        process.kill(host.pid, 'SIGKILL')
        rmSync(trial, { recursive: true, force: true })
        throw new Stop('The host was still running after the app quit.')
      }
      console.log('  the app quit, and its host went with it')
    }
    rmSync(trial, { recursive: true, force: true })
  }
}

/** Signs the DMG, has Apple notarize it, and staples the ticket. The app inside was notarized and stapled by Tauri. */
function notarizeDmg(bundle: Bundle, identity: string, notary: NotaryAuth): void {
  console.log('\n== notarizing the DMG')
  if (spawnSync('xcrun', ['stapler', 'validate', bundle.app]).status !== 0) throw new Stop('Tauri did not staple a notarization ticket to the app, so the DMG and the updater archive hold an app without one.')
  run('codesign the DMG', 'codesign', ['--force', '--sign', identity, '--timestamp', bundle.dmg])
  const submitted = spawnSync('xcrun', ['notarytool', 'submit', bundle.dmg, '--wait', '--output-format', 'json', ...notarytoolCredentials(notary)], { encoding: 'utf8' })
  const verdict = notarizationVerdict(String(submitted.stdout || submitted.stderr))
  console.log(`  submission ${verdict.id}: ${verdict.status}`)
  if (!verdict.accepted) {
    const log = spawnSync('xcrun', ['notarytool', 'log', verdict.id, ...notarytoolCredentials(notary)], { encoding: 'utf8' })
    throw new Stop(`Apple did not accept the DMG (${verdict.status}). Its log:\n${`${log.stdout}${log.stderr}`.trim()}`)
  }
  run('stapler staple', 'xcrun', ['stapler', 'staple', bundle.dmg])
}

/** What Gatekeeper and the stapler say of the app and the DMG, as a Mac that downloads them would ask. */
function checkGatekeeper(bundle: Bundle): void {
  const checks: [string, string, string[]][] = [
    ['codesign --verify --deep --strict --verbose=2 (app)', 'codesign', ['--verify', '--deep', '--strict', '--verbose=2', bundle.app]],
    ['spctl -a -vvv -t exec (app)', 'spctl', ['-a', '-vvv', '-t', 'exec', bundle.app]],
    ['spctl -a -vvv -t open --context context:primary-signature (DMG)', 'spctl', ['-a', '-vvv', '-t', 'open', '--context', 'context:primary-signature', bundle.dmg]],
    ['stapler validate (app)', 'xcrun', ['stapler', 'validate', bundle.app]],
    ['stapler validate (DMG)', 'xcrun', ['stapler', 'validate', bundle.dmg]],
  ]
  const failed: string[] = []
  for (const [label, command, args] of checks) {
    const result = spawnSync(command, args, { encoding: 'utf8' })
    console.log(`\n== ${label}\n${`${result.stdout}${result.stderr}`.trim()}`)
    if (result.status !== 0) failed.push(label)
  }
  if (failed.length) throw new Stop(`Gatekeeper would not open the release:\n- ${failed.join('\n- ')}`)
}

/** Only the paths needed for the local toolchains and their caches cross into a QA build. */
export function qaEnvironment(work: string, parent: NodeJS.ProcessEnv = process.env, source?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const key of ['HOME', 'PATH', 'USER', 'TMPDIR', 'LANG', 'BUN_INSTALL', 'CARGO_HOME', 'RUSTUP_HOME']) {
    if (parent[key]) env[key] = parent[key]
  }
  return {
    ...env, ...MAC_BUNDLE_ENV, APPLE_SIGNING_IDENTITY: '-', PI_OFFLINE: '1',
    HOBKIN_BUNDLE_PI: bundlePi(parent) ? '1' : '0',
    CARGO_TARGET_DIR: join(work, 'target'), CARGO_BUILD_JOBS: '5', CARGO_NET_OFFLINE: 'true',
    RUSTFLAGS: remappedRustflags(parent, source),
  }
}

type BuildMode = { kind: 'qa' } | { kind: 'release'; signing: ReleaseSigning }

export function tauriArguments(source: string, triple: string, kind: BuildMode['kind']): string[] {
  const args = ['--bun', join(source, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', '--config']
  const file = 'scripts/package/tauri.release.conf.json'
  if (kind === 'release') return [...args, file, '--target', triple]

  // QA runs the release updater, but never produces a publishable update.
  const qa: { bundle: { createUpdaterArtifacts: boolean } } = JSON.parse(readFileSync(join(source, file), 'utf8'))
  qa.bundle.createUpdaterArtifacts = false
  return [...args, JSON.stringify(qa), '--ci', '--target', triple, '--', '--offline', '--locked']
}

/** Shared packaging ends at the signed app. The release caller alone can open, notarize or publish it. */
async function assembleMac(commit: string, chip: Chip, work: string, mode: BuildMode) {
  const triple = `${chip}-apple-darwin`
  const env = mode.kind === 'qa' ? qaEnvironment(work) : withoutSecrets()
  const bundledPi = bundlePi(env)
  const source = exportCommit(commit, work, env)
  await verifyPiForBuild(source)
  const plain = { cwd: source, env }
  for (const cwd of [join(source, 'packages/hobkin'), source]) {
    step('install frozen Bun packages', process.execPath, ['install', '--offline', '--frozen-lockfile', '--ignore-scripts'], { ...plain, cwd })
  }
  const bun = mode.kind === 'qa' ? process.execPath : await officialBun(source, chip, work)
  const scripts = join(source, 'scripts', 'package')
  step('stage', process.execPath, ['--no-env-file', join(scripts, 'stage.ts'), '--client', source, '--client-commit', commit, '--runtime', join(source, 'packages', 'hobkin'), '--runtime-commit', commit, '--chip', chip, '--bun', bun], plain)
  const manifest: unknown = JSON.parse(readFileSync(join(source, 'dist/package/manifest.json'), 'utf8'))
  assertPiMode(manifest, bundledPi)
  step('sign the staged Mach-O files', process.execPath, [join(scripts, 'sign.ts')], plain)
  step('check the stage runs alone', process.execPath, ['--no-env-file', join(scripts, 'check.ts')], plain)
  // An earlier build's bundle or half-written compressed UI assets are never taken for this one's.
  rmSync(join(work, 'target', triple, 'release', 'bundle'), { recursive: true, force: true })
  const cargoBuildDir = join(work, 'target', triple, 'release', 'build')
  clearCodegenAssets(cargoBuildDir)
  const tauriEnv = mode.kind === 'qa' ? qaEnvironment(work, process.env, source) : tauriEnvironment(mode.signing, work, source)
  step('tauri build', process.execPath, tauriArguments(source, triple, mode.kind), { cwd: source, env: tauriEnv })
  const codegenAssets = verifyCodegenAssets(cargoBuildDir)
  if (codegenAssets.problems.length) throw new Stop(`Embedded UI assets failed integrity verification:\n- ${codegenAssets.problems.join('\n- ')}`)
  console.log(`\n== embedded UI assets\n  verified ${codegenAssets.files} compressed assets`)

  const bundle = bundleOf(work, triple, chip, mode.kind)
  checkSignatures(bundle.app, mode.kind === 'qa' ? '-' : mode.signing.identity!)
  const executable = join(bundle.app, 'Contents', 'MacOS', 'hobkin')
  const leaked = binaryUserPathProblems(executable, shown(executable))
  if (leaked.length) throw new Stop(`The release binary leaks local user paths:\n- ${leaked.join('\n- ')}`)
  // A later private installation must see the committed inputs, not the stage's temporary subset.
  for (const name of ['package.json', 'bun.lock']) {
    const shipped = readFileSync(join(bundle.app, 'Contents/Resources/app/node_modules/hobkin', name))
    if (!shipped.equals(readFileSync(join(source, 'packages/hobkin', name)))) throw new Stop(`The app changed Hobkin's ${name}.`)
  }
  return { bundle, source, manifest }
}

export async function buildLocalMac(work: string, chip: Chip) {
  if (!isBuildChip(chip)) throw new Stop('Unsupported QA chip.')
  const commit = run('pin QA revision', 'git', ['-C', REPO, 'rev-parse', '--verify', 'HEAD^{commit}'], {
    env: qaEnvironment(work), stdio: ['ignore', 'pipe', 'inherit'],
  }).trim()
  if (!/^[a-f0-9]{40}$/.test(commit)) throw new Stop('Expected one full commit ID.')
  console.log(`Building a local QA installer from ${commit}. Uncommitted edits are not included.`)
  const { bundle, manifest } = await assembleMac(commit, chip, work, { kind: 'qa' })
  return { app: bundle.app, dmg: bundle.dmg, version: bundle.version, commit, manifest }
}

async function build(args: readonly string[]): Promise<void> {
  const { chip, commit: named, work } = buildArguments(args)
  const triple = `${chip}-apple-darwin`
  const signing = releaseSigning(process.env)
  preflight(signing, triple)
  const commit = run('git rev-parse', 'git', ['-C', REPO, 'rev-parse', '--verify', `${named}^{commit}`]).trim()
  if (signing.adHoc) console.log('A proof run: everything is signed ad hoc, and the run stops before notarization. Nothing is sent to Apple.')
  console.log(`Building Hobkin for ${chip} from ${commit}, in ${work}.`)

  const { bundle, source } = await assembleMac(commit, chip, work, { kind: 'release', signing })
  checkUpdaterArchive(bundle, source, false)
  await openApp(bundle.app)

  if (!signing.notary) {
    throw new Stop(`Hobkin ${bundle.version} for ${chip} is built and signed in ${shown(bundle.app)}, but not notarized, so it is not copied to dist/built and release.ts cannot publish it. Nothing was sent to Apple.\n- ${signing.problems.join('\n- ')}`)
  }
  notarizeDmg(bundle, signing.identity!, signing.notary)
  checkUpdaterArchive(bundle, source, true)
  checkGatekeeper(bundle)

  const out = join(REPO, 'dist', 'built', chip)
  rmSync(out, { recursive: true, force: true })
  mkdirSync(out, { recursive: true })
  for (const file of [bundle.dmg, bundle.archive, bundle.signature]) copyFileSync(file, join(out, file.split('/').pop()!))
  writeFileSync(join(out, 'build.json'), `${JSON.stringify({ version: bundle.version, chip, commit, dmg: bundle.dmg.split('/').pop(), notarized: true }, null, 2)}\n`)
  console.log(`\nHobkin ${bundle.version} for ${chip} is signed, notarized and stapled, in ${shown(out)}. Run release.ts once every chip is built.`)
}

if (import.meta.main) {
  build(process.argv.slice(2)).catch((error: unknown) => {
    console.error(`\nbuild: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  })
}
