import { accessSync, constants, statSync } from 'node:fs'

// Conformance checks rely on Node's permission model. Never substitute Bun or a binary from the reviewed checkout.
export function proofNode(): string | undefined {
  if (!process.versions.bun) return process.execPath
  return ['/opt/homebrew/bin/node', '/usr/local/bin/node', '/usr/bin/node'].find(path => {
    try { accessSync(path, constants.X_OK); return statSync(path).isFile() } catch { return false }
  })
}
