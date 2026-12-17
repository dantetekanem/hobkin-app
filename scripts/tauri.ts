import { spawn } from 'node:child_process'

// Tauri's watcher terminates the native process without consulting the window. Native edits take effect the next
// time a developer opens the app; the frontend dev server still queues its own reloads through the window.
const args = process.argv.slice(2)
if (args[0] === 'dev' && !args.includes('--no-watch')) args.splice(1, 0, '--no-watch')
const cli = spawn(process.execPath, ['--bun', './node_modules/@tauri-apps/cli/tauri.js', ...args], { stdio: 'inherit' })
cli.once('error', () => { process.exitCode = 1 })
cli.once('exit', code => { process.exitCode = code ?? 1 })
