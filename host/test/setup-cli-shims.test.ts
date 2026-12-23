import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join } from 'node:path'
import { test } from 'node:test'
import { cliBin, ensureCliShims } from '../src/setup/cli-shims.ts'

test('ensureCliShims writes executable hobkin and pi shims and puts client/bin on PATH before carried Bun', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-cli-shims-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))

  const hobkinScript = join(root, 'fake hobkin.mjs')
  const piScript = join(root, 'fake pi.mjs')
  writeFileSync(hobkinScript, 'console.log("hobkin:" + process.argv.slice(2).join(","))\n')
  writeFileSync(piScript, 'console.log("pi:" + process.argv.slice(2).join(","))\n')

  const env: NodeJS.ProcessEnv = { PATH: ['/usr/bin', '/bin', '/carried/bun'].join(delimiter) }
  const result = ensureCliShims(root, {
    bun: process.execPath,
    hobkinMain: hobkinScript,
    piCli: piScript,
    env,
    carried: '/carried/bun',
  })

  assert.equal(result.bin, cliBin(root))
  assert.deepEqual(result.written, ['hobkin', 'pi'])
  assert.deepEqual(env.PATH?.split(delimiter), ['/usr/bin', '/bin', cliBin(root), '/carried/bun'])

  const hobkinRun = spawnSync(join(result.bin, 'hobkin'), ['--help', 'one two'], { encoding: 'utf8' })
  assert.equal(hobkinRun.status, 0)
  assert.equal(hobkinRun.stdout.trim(), 'hobkin:--help,one two')

  const piRun = spawnSync(join(result.bin, 'pi'), ['--version'], { encoding: 'utf8' })
  assert.equal(piRun.status, 0)
  assert.equal(piRun.stdout.trim(), 'pi:--version')
})
