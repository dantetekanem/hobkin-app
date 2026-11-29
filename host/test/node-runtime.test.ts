import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'

for (const entry of ['../../packages/hobkin/src/cli/main.mjs', '../src/main.ts']) {
  test(`${entry} gives workers its own Node before the inherited PATH`, (t) => {
    const bin = mkdtempSync(join(tmpdir(), 'node-path-'))
    t.after(() => rmSync(bin, { recursive: true, force: true }))
    writeFileSync(join(bin, 'node'), '#!/bin/sh\necho wrong-node\n', { mode: 0o755 })
    const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import ${JSON.stringify(new URL(entry, import.meta.url).href)}
      import { execFileSync } from 'node:child_process'
      console.log(execFileSync('node', ['--version'], { encoding: 'utf8' }).trim())
    `], { encoding: 'utf8', env: { ...process.env, PATH: [bin, process.env.PATH].join(delimiter) } })
    assert.equal(result.status, 0, result.stderr)
    assert.equal(result.stdout.trim(), process.version)
  })
}
