import { execFile } from 'node:child_process'
import { copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Unavailable } from '../commands.ts'
import { pinnedPi } from './install.ts'

const source = dirname(fileURLToPath(import.meta.resolve('hobkin/package.json')))
const agent = '@earendil-works/pi-coding-agent'
const flags = ['install', '--production', '--ignore-scripts', '--frozen-lockfile', '--linker=hoisted']

export const privatePiProject = (root: string) => join(root, 'client', 'pi', pinnedPi())

type Install = (file: string, args: readonly string[], cwd: string) => Promise<void>

const install: Install = (file, args, cwd) => new Promise((resolve, reject) => {
  execFile(file, [...args], { cwd, timeout: 5 * 60_000, maxBuffer: 1024 * 1024 }, error => {
    // Package manager output may contain private registry addresses or credentials.
    if (error) reject(new Unavailable('Bun could not download and verify Pi. Check your connection and try again.'))
    else resolve()
  })
})

function verify(project: string): void {
  const folder = join(project, 'node_modules', agent)
  try {
    const manifest = JSON.parse(readFileSync(join(folder, 'package.json'), 'utf8'))
    if (manifest.name === agent && manifest.version === pinnedPi()
      && lstatSync(project).isDirectory() && lstatSync(folder).isDirectory()
      && lstatSync(join(folder, 'dist/index.js')).isFile()
      && lstatSync(join(folder, 'dist/bundle/cli.js')).isFile()) return
  } catch {
    // A partial install is never offered as ready.
  }
  throw new Unavailable('The private Pi installation is incomplete or the wrong version. No files were replaced.')
}

/** Only the live desktop supplies this callback. No global install, lifecycle scripts or writes to the signed app. */
export function privatePiInstaller(root: string, run: Install = install): () => Promise<void> {
  const target = privatePiProject(root)
  const put = async () => {
    if (existsSync(target)) return verify(target)
    const parent = dirname(target)
    mkdirSync(parent, { recursive: true, mode: 0o700 })
    const stage = mkdtempSync(join(parent, '.install-'))
    try {
      for (const file of ['package.json', 'bun.lock']) copyFileSync(join(source, file), join(stage, file))
      await run(process.execPath, flags, stage)
      verify(stage)
      if (existsSync(target)) return verify(target)
      renameSync(stage, target)
    } finally {
      rmSync(stage, { recursive: true, force: true })
    }
  }
  let pending: Promise<void> | undefined
  return () => pending ??= put().finally(() => { pending = undefined })
}
