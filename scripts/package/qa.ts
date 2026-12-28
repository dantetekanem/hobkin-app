/** bun run qa — local rehearsal only. Production signing, notarization and release gathering live elsewhere. */
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join, resolve } from 'node:path'
import { buildLocalMac, qaEnvironment } from './build.ts'
import { isBuildChip } from './feed.ts'
import { openTestMac, requireGuest } from './qa-vm.ts'

const output = resolve(import.meta.dirname, '../../dist/qa.noindex')

/** Select a native QA path, not a cross-compilation fallback. */
export function qaTarget(platform: string, arch: string) {
  if (platform === 'darwin' && arch === 'arm64' && isBuildChip('aarch64')) return 'aarch64' as const
  throw Error('QA currently requires an Apple silicon Mac.')
}

const record = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null

export function verifyStage(data: unknown, commit: string, version: string) {
  const matches = (part: unknown) => record(part) && part.source === 'archive' && part.commit === commit && part.version === version
  if (!record(data) || data.format !== 1 || !isBuildChip(data.chip) || !matches(data.app) || !matches(data.runtime)) {
    throw Error('The stage does not match the requested revision, version or target.')
  }
}

export function runTool(command: string, args: string[]): string {
  const result = spawnSync(command, args, { encoding: 'utf8', env: qaEnvironment(output) })
  if (result.error) throw result.error
  if (result.status !== 0) throw Error(`${command} failed (${result.status}): ${result.stderr.trim()}`)
  // codesign writes its signature description on stderr.
  return command === 'codesign' ? result.stderr : result.stdout
}

/** Compare the code-directory hashes, including the seal over the resources. Never open the app on this Mac. */
export function verifyInstaller({ app, dmg }: { app: string; dmg: string }, run = runTool) {
  const identity = (path: string) => {
    const info = run('codesign', ['-dvvv', path])
    const hash = /^CDHash=([0-9a-f]{40})$/m.exec(info)?.[1]
    if (!hash || !/^Signature=adhoc$/m.test(info)) throw Error('Expected a locally signed QA app.')
    return hash
  }
  const expected = identity(app)
  if (run('lipo', ['-archs', join(app, 'Contents/MacOS/hobkin')]).trim() !== 'arm64') throw Error('Expected an arm64 app.')
  run('codesign', ['-s', '-', '--timestamp=none', dmg])
  run('codesign', ['--verify', '--strict', dmg])
  run('hdiutil', ['verify', '-quiet', dmg])
  const mount = mkdtempSync(join(tmpdir(), 'hobkin-qa-'))
  try {
    run('hdiutil', ['attach', '-readonly', '-nobrowse', '-noautoopen', '-mountpoint', mount, dmg])
    try {
      const inside = join(mount, 'hobkin.app')
      run('codesign', ['--verify', '--deep', '--strict', inside])
      if (identity(inside) !== expected) throw Error('The app inside the installer does not match this build.')
    } finally {
      run('hdiutil', ['detach', '-quiet', mount])
    }
  } finally {
    // Never recursively delete a mount point, including after a failed detach.
    if (existsSync(mount)) rmdirSync(mount)
  }
}

export async function prepareInstaller() {
  const chip = qaTarget(process.platform, process.arch)
  requireGuest()
  mkdirSync(output, { recursive: true, mode: 0o700 })
  const folder = mkdtempSync(join(output, 'run-'))
  const work = join(folder, 'build')
  try {
    const build = await buildLocalMac(work, chip)
    verifyStage(build.manifest, build.commit, build.version)
    verifyInstaller(build)
    const dmg = join(folder, basename(build.dmg))
    const sha256 = createHash('sha256').update(readFileSync(build.dmg)).digest('hex')
    const receipt = { commit: build.commit, version: build.version, chip, sha256, notarized: false }
    renameSync(build.dmg, dmg)
    writeFileSync(join(folder, 'qa.json'), JSON.stringify(receipt, null, 2) + '\n', { flag: 'wx' })
    console.log(`Verified ${dmg}\nSHA-256 ${sha256}\nLocal QA only. Not notarized or published.`)
    return { folder, dmg, ...receipt }
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
}

if (import.meta.main) {
  try {
    if (process.argv.length !== 2) throw Error('Usage: bun run qa')
    openTestMac(await prepareInstaller(), runTool)
  } catch (error) {
    console.error(`qa: ${error instanceof Error ? error.message : String(error)}`)
    process.exitCode = 1
  }
}
