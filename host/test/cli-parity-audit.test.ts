import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import { allCommands } from '#shared/commands/registry.ts'
import { createClientTool } from '../src/client-tool.ts'

const repoRoot = fileURLToPath(new URL('../../', import.meta.url))
const cliEntry = join(repoRoot, 'packages/hobkin/src/cli/main.mjs')
const paritySpec = join(repoRoot, '_specs/013-hobkin-access/cli-parity.md')
const screensFile = join(repoRoot, 'ui/src/app/screens.ts')

const PARITY_CLI_FAMILIES = [
  'open', 'ui', 'menu', 'window', 'home', 'chat', 'agents', 'work', 'ludicrous', 'autoresearch',
  'reviews', 'reports', 'routines', 'actions', 'questions', 'reminders', 'workflows', 'integrations',
  'mcp', 'settings', 'models', 'tiers', 'providers', 'setup', 'directions', 'backup', 'skills',
  'extensions', 'memory', 'proof', 'canvas', 'voice', 'alerts', 'update',
] as const

const SCREEN_OPENER_TOKENS: Record<string, string> = {
  home: 'home',
  reports: 'reports',
  routines: 'routines',
  actions: 'actions',
  reviews: 'reviews',
  work: 'work',
  world: 'world',
  yolo: 'yolo',
  ludicrous: 'ludicrous',
  project: 'project',
  proof: 'proof',
  agent: 'agent',
  mind: 'mind',
  digest: 'digest',
  review: 'review',
  settings: 'settings',
  integrations: 'integrations',
  skills: 'skills',
  extensions: 'extensions',
  memory: 'memory',
  canvas: 'canvas',
}

function runPackagedCli(args: string[], home: string, cwd: string) {
  return new Promise<{ code: number; stdout: string; stderr: string }>(resolve => {
    execFile(cliEntry, [...args, '--home', home], {
      cwd,
      timeout: 15_000,
      env: { HOME: cwd, HOBKIN_HOME: home, HOBKIN_TURN: '', HOBKIN_RUN: '', PATH: process.env.PATH ?? '' },
    }, (error, stdout, stderr) => resolve({ code: error ? 1 : 0, stdout, stderr }))
  })
}

test('B36: cli-parity.md accounts for all 125 unique gap IDs and ledger batches without duplicates', () => {
  const text = readFileSync(paritySpec, 'utf8')
  const gapMatches = [...text.matchAll(/^- \[(x| )\] \*\*([A-Z]{2}-\d{2}) · ([^\n]+)/gm)]
  const gapIds = gapMatches.map(match => match[2]!)
  assert.equal(gapIds.length, 125, `expected exactly 125 parity gap IDs, found ${gapIds.length}`)
  assert.equal(new Set(gapIds).size, 125, 'parity gap IDs must be unique')

  for (const [, checked, id, body] of gapMatches) {
    assert.ok(body!.trim().length >= 20, `gap ${id} must document its scope or evidence`)
    if (checked === ' ') {
      // Only UI-07 remains explicitly open pending physical desktop walkthrough authorization.
      assert.equal(id, 'UI-07', `unexpected unchecked gap ID ${id}; document or complete it`)
    }
  }

  const batchMatches = [...text.matchAll(/^\| \[(x| )\] \| (B\d+[a-z]?) · ([^|]+)\|/gm)]
  const batchIds = batchMatches.map(match => match[2]!)
  assert.ok(batchIds.length >= 80, `expected full batch ledger, found ${batchIds.length}`)
  assert.equal(new Set(batchIds).size, batchIds.length, 'batch IDs in ledger must be unique')
})

test('B36: every core screen in ui/src/app/screens.ts is covered by the packaged CLI open grammar', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'hobkin-b36-screens-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const home = join(temp, 'home')

  // A screen that only the development app shows, on a line of its own there, is no screen of the packaged one.
  const source = readFileSync(screensFile, 'utf8').split('\n').filter(line => !line.includes('import.meta.env?.DEV')).join('\n')
  const screenIds = [...source.matchAll(/\{\s*id:\s*'([a-z0-9-]+)',\s*label:/g)].map(match => match[1]!)
  assert.deepEqual(screenIds.toSorted(), Object.keys(SCREEN_OPENER_TOKENS).toSorted())

  const openHelp = await runPackagedCli(['open', '--help'], home, temp)
  assert.equal(openHelp.code, 0, openHelp.stderr)
  for (const id of screenIds) {
    const token = SCREEN_OPENER_TOKENS[id]
    assert.ok(token, `core screen "${id}" is missing from B36 SCREEN_OPENER_TOKENS parity inventory`)
    assert.ok(openHelp.stdout.includes(token), `packaged \`hobkin open --help\` does not document core screen "${id}"`)
  }
  assert.equal(existsSync(home), false, 'help inspection must not create the disposable home directory')
})

test('B36 / B36b: packaged CLI entry point is executable via shebang and all 34 parity families serve clean help without side effects', { timeout: 30_000 }, async t => {
  const mode = statSync(cliEntry).mode
  assert.notEqual(mode & 0o111, 0, 'packages/hobkin/src/cli/main.mjs must keep its executable permission bit')
  assert.ok(readFileSync(cliEntry, 'utf8').startsWith('#!/usr/bin/env bun\n'), 'main.mjs must keep its bun shebang')

  const temp = mkdtempSync(join(tmpdir(), 'hobkin-b36-help-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const home = join(temp, 'home')

  const topHelp = await runPackagedCli(['--help'], home, temp)
  assert.equal(topHelp.code, 0, topHelp.stderr)
  assert.ok(topHelp.stdout.includes('Usage: hobkin'), 'top-level help must print usage')

  await Promise.all(PARITY_CLI_FAMILIES.map(async family => {
    const res = await runPackagedCli([family, '--help'], home, temp)
    assert.equal(res.code, 0, `${family} --help failed: ${res.stderr}`)
    assert.ok(res.stdout.trim().length > 0, `${family} --help produced empty output`)
  }))
  assert.equal(existsSync(home), false, 'read-only CLI help checks must never create or write to home')
})

test('B36: raw host-proxy commands, self-approval flags, and outside-gated internal client commands are refused', async t => {
  const temp = mkdtempSync(join(tmpdir(), 'hobkin-b36-nobypass-'))
  t.after(() => rmSync(temp, { recursive: true, force: true }))
  const home = join(temp, 'home')

  // 1. No raw host-command proxy verbs at the public CLI.
  for (const rawVerb of ['client', 'dispatch', 'eval', 'rpc']) {
    const res = await runPackagedCli([rawVerb], home, temp)
    assert.notEqual(res.code, 0, `raw proxy verb "${rawVerb}" must be rejected`)
  }

  // 2. No self-approval bypass flags on confirmation-gated commands.
  const bypassAttempts: string[][] = [
    ['ludicrous', 'go', 'r1', '--yes'],
    ['ludicrous', 'plan', 'harbor', '--tier', '30', '--idea-file', '-', '--approved'],
    ['chat', 'send', '--to', 'main:main', '--text-file', '-', '--request-id', 'req-1', '--yes'],
    ['mcp', 'remove', 'demo', '--yes'],
    ['integrations', 'github', 'issue', 'close', 'org/repo', '1', '--yes'],
  ]
  for (const argv of bypassAttempts) {
    const res = await runPackagedCli(argv, home, temp)
    assert.notEqual(res.code, 0, `approval bypass attempt "${argv.join(' ')}" must fail closed`)
    assert.equal(res.stdout, '', `rejected command "${argv.join(' ')}" must not print a success receipt`)
  }
  assert.equal(existsSync(home), false, 'refused bypass attempts must not create or mutate home')

  // 3. Internal agent `client` tool enforces `hobkin && !outside` (no generic proxy for outside/window-only commands).
  let runCalls = 0
  const tool = createClientTool({
    run: async () => {
      runCalls++
      return { ok: true, value: null }
    },
  })
  const listed = await tool.execute('list-1', { action: 'list' })
  const listedNames = new Set((listed.details as Array<{ name: string }>).map(entry => entry.name))
  const outsideCommands = allCommands().filter(([, cmd]) => cmd.outside).map(([name]) => name)
  assert.ok(outsideCommands.length > 0, 'registry must define outside-gated commands')
  for (const name of ['work.ludicrous.plan', 'work.ludicrous.go', 'work.ludicrous.stop', 'pool.pair', 'pool.remove']) {
    assert.ok(outsideCommands.includes(name), `expected ${name} to remain outside-gated in registry`)
    assert.equal(listedNames.has(name), false, `outside command ${name} must never be listed by client tool`)
    await assert.rejects(
      () => tool.execute(`run-${name}`, { action: 'run', name, args: {} }),
      /needs the user's yes in the window/i,
    )
  }
  assert.equal(runCalls, 0, 'refused outside commands must never reach host execution')
})
