/**
 * Builds the .deb and the .rpm for this computer's chip from the working tree, after `bun run bootstrap`:
 *
 *   bun run package:linux
 *
 * They go to src-tauri/target/release/bundle. They carry no updater, since the release feed has only Mac builds.
 */
import { spawnSync } from 'node:child_process'
import { resolve } from 'node:path'
import release from './tauri.release.conf.json' with { type: 'json' }

const config = { app: release.app, bundle: { resources: release.bundle.resources } }

for (const args of [
  ['--no-env-file', 'scripts/package/stage.ts'],
  ['--no-env-file', 'scripts/package/check.ts'],
  ['--bun', 'node_modules/@tauri-apps/cli/tauri.js', 'build', '--config', JSON.stringify(config), '--', '--locked'],
]) {
  const { status } = spawnSync(process.execPath, args, { cwd: resolve(import.meta.dirname, '..', '..'), stdio: 'inherit' })
  if (status !== 0) process.exit(status ?? 1)
}
