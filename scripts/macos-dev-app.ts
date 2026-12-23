import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const identifier = 'dev.hobkin.client.local-dev'
const executable = 'hobkin'

function run(args: string[]): void {
  const [command, ...params] = args
  if (!command) throw new Error('Expected a command')
  const result = spawnSync(command, params, { stdio: 'inherit' })
  if (result.error) throw result.error
  if (result.status !== 0) throw new Error(`${command} failed (${result.signal ?? result.status})`)
}

export function stageMacDevApp(binary: string, output: string, tauri: string, identity = '-'): string {
  const app = join(output, 'Hobkin Development.app')
  const contents = join(app, 'Contents')
  const macOS = join(contents, 'MacOS')
  mkdirSync(macOS, { recursive: true })
  copyFileSync(binary, join(macOS, executable))

  const plist = join(contents, 'Info.plist')
  copyFileSync(join(tauri, 'Info.plist'), plist)
  const metadata = {
    CFBundleIdentifier: identifier,
    CFBundleExecutable: executable,
    CFBundlePackageType: 'APPL',
    CFBundleName: 'Hobkin (Development)',
    CFBundleDisplayName: 'Hobkin (Development)',
  }
  for (const [key, value] of Object.entries(metadata)) {
    run(['/usr/bin/plutil', '-insert', key, '-string', value, plist])
  }
  run(['/usr/bin/codesign', '--force', '--sign', identity, '--timestamp=none', '--options', 'runtime', '--entitlements', join(tauri, 'entitlements.plist'), app])
  return app
}

if (import.meta.main) {
  const [binary, ...args] = process.argv.slice(2)
  if (!binary) throw new Error('Expected the Hobkin executable from Cargo')
  const root = join(dirname(fileURLToPath(import.meta.url)), '..')
  const app = stageMacDevApp(resolve(binary), join(root, 'dist', 'macos-dev'), join(root, 'src-tauri'), process.env.HOBKIN_DEV_SIGNING_IDENTITY || '-')
  // LaunchServices makes the app, rather than Bun or the shell, responsible for macOS privacy prompts.
  const env = ['PATH', 'HOBKIN_CLIENT_HOME'].flatMap(key => {
    const value = process.env[key]
    return value === undefined ? [] : ['--env', `${key}=${key === 'HOBKIN_CLIENT_HOME' ? resolve(value) : value}`]
  })
  run(['/usr/bin/open', '-W', ...env, app, '--args', ...args])
}
