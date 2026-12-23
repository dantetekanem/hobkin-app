import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { withFolders } from '../pi/login-path.ts'

/**
 * Executable `hobkin` and `pi` shims under `<home>/client/bin` so agents, setup routines, and MCP helpers
 * inside a packaged `.app` (which strips `node_modules/.bin` symlinks) can invoke `hobkin` and `pi` on a fresh
 * Mac without a global Node/Bun/Hobkin install.
 */

export const cliBin = (root: string): string => join(root, 'client', 'bin')

const shellQuote = (value: string): string => `'${value.replaceAll("'", "'\\''")}'`

const wrapperText = (bun: string, script: string): string => `#!/bin/sh\nexec ${shellQuote(bun)} ${shellQuote(script)} "$@"\n`

function writeShimIfChanged(target: string, content: string): void {
  try {
    if (existsSync(target) && readFileSync(target, 'utf8') === content) {
      chmodSync(target, 0o755)
      return
    }
  } catch {
    // Rewrite below.
  }
  const temp = `${target}.${process.pid}.tmp`
  writeFileSync(temp, content, { mode: 0o755 })
  chmodSync(temp, 0o755)
  renameSync(temp, target)
}

export interface CliShimOptions {
  /** Bun binary to exec inside the wrapper. Defaults to the current process executable. */
  bun?: string
  /** Path to `hobkin/src/cli/main.mjs`. Resolved from the staged/linked `hobkin` package by default. */
  hobkinMain?: string
  /** Path to Pi's CLI entrypoint, or null to skip writing a `pi` shim. */
  piCli?: string | null
  /** Environment whose PATH gets `<home>/client/bin` appended before the carried runtime dir. */
  env?: NodeJS.ProcessEnv
  /** Carried runtime directory kept last on PATH. */
  carried?: string
}

export function defaultHobkinMain(): string {
  return fileURLToPath(import.meta.resolve('hobkin/src/cli/main.mjs'))
}

export function defaultPiCli(hobkinMain: string): string | null {
  const candidate = resolve(dirname(hobkinMain), '..', '..', 'node_modules', '@earendil-works', 'pi-coding-agent', 'dist', 'bundle', 'cli.js')
  return existsSync(candidate) ? candidate : null
}

/** Writes executable `hobkin` (and bundled `pi`) shims in `<home>/client/bin` and adds that folder to `env.PATH`. */
export function ensureCliShims(root: string, options: CliShimOptions = {}): { bin: string; written: string[] } {
  const bin = cliBin(root)
  const bun = options.bun ?? process.execPath
  const hobkinMain = options.hobkinMain ?? defaultHobkinMain()
  const piCli = options.piCli === undefined ? defaultPiCli(hobkinMain) : options.piCli
  const env = options.env ?? process.env
  const carried = options.carried ?? dirname(bun)

  mkdirSync(bin, { recursive: true, mode: 0o700 })
  const written: string[] = []
  if (existsSync(hobkinMain)) {
    writeShimIfChanged(join(bin, 'hobkin'), wrapperText(bun, hobkinMain))
    written.push('hobkin')
  }
  if (piCli && existsSync(piCli)) {
    writeShimIfChanged(join(bin, 'pi'), wrapperText(bun, piCli))
    written.push('pi')
  }
  if (written.length > 0) {
    env.PATH = withFolders(env.PATH ?? '', [bin], carried)
  }
  return { bin, written }
}
