import { spawn } from 'node:child_process'

// Tauri's watcher terminates the native process without consulting the window. Native edits take effect the next
// time a developer opens the app; the frontend dev server still queues its own reloads through the window.
const args = process.argv.slice(2)
const env = { ...process.env }
if (args[0] === 'dev') {
  if (!args.includes('--no-watch')) args.splice(1, 0, '--no-watch')
  if (process.platform === 'darwin') {
    // Cargo runs from src-tauri. Route the built binary through LaunchServices so macOS attributes privacy
    // prompts to Hobkin, even if this command itself was started by a shell or a background process.
    for (const arch of ['AARCH64', 'X86_64']) {
      env[`CARGO_TARGET_${arch}_APPLE_DARWIN_RUNNER`] ??= 'bun ../scripts/macos-dev-app.ts'
    }
  }
}
const cli = spawn(process.execPath, ['--bun', './node_modules/@tauri-apps/cli/tauri.js', ...args], { stdio: 'inherit', env })
cli.once('error', () => { process.exitCode = 1 })
cli.once('exit', code => { process.exitCode = code ?? 1 })
