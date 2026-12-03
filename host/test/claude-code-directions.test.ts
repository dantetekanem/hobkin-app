import assert from 'node:assert/strict'
import { chmodSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { claudeDirections, readPiAgentsDirections, sharedPiDirections } from '../src/claude-code/directions.ts'
import { temporaryDirectory } from './support.ts'

const workDirections = (purpose: string) => `Work directions for ${purpose}.`

/** A home with Pi's folder, its AGENTS.md when given, and the user's Claude Code memory. */
function home(t: TestContext, pi?: string) {
  const root = temporaryDirectory(t)
  const agentDir = join(root, '.pi', 'agent')
  mkdirSync(agentDir, { recursive: true })
  if (pi !== undefined) writeFileSync(join(agentDir, 'AGENTS.md'), pi)
  mkdirSync(join(root, '.claude'))
  const claudeMemory = join(root, '.claude', 'CLAUDE.md')
  writeFileSync(claudeMemory, '# Mine\n\n- Keep it short.\n')
  return { home: root, agentDir, claudeMemory }
}

test("Pi's AGENTS.md reads without its byte-order mark, and as nothing when it is missing, not a regular file, unreadable or over 64 KiB", (t) => {
  assert.equal(readPiAgentsDirections(home(t, '﻿# Pi\n\n- Prove claims.\n').agentDir), '# Pi\n\n- Prove claims.\n')
  assert.equal(readPiAgentsDirections(home(t).agentDir), '')
  const folder = home(t).agentDir
  mkdirSync(join(folder, 'AGENTS.md'))
  assert.equal(readPiAgentsDirections(folder), '')
  assert.equal(readPiAgentsDirections(home(t, 'x'.repeat(65536)).agentDir).length, 65536)
  assert.equal(readPiAgentsDirections(home(t, 'x'.repeat(65537)).agentDir), '')
  if (process.getuid?.() !== 0) {
    const locked = home(t, '- Prove claims.\n').agentDir
    chmodSync(join(locked, 'AGENTS.md'), 0o000)
    assert.equal(readPiAgentsDirections(locked), '')
  }
})

test("a run on Claude Code gets Pi's AGENTS.md only behind a launcher, and only when the user's Claude Code memory does not import it", (t) => {
  const where = home(t, '- Prove claims.\n')
  assert.equal(sharedPiDirections({ ...where, launcher: false }), '', "without a launcher hobkin's own AGENTS.md learns Pi's rules")
  assert.equal(sharedPiDirections({ ...where, agentDir: undefined, launcher: true }), '', 'a home given no Pi folder reads none')
  assert.equal(sharedPiDirections({ ...where, launcher: true }), '- Prove claims.\n')

  writeFileSync(where.claudeMemory, '# Mine\n\n@~/.pi/agent/AGENTS.md\n')
  assert.equal(sharedPiDirections({ ...where, launcher: true }), '', 'Claude Code already loads it through the import')
  writeFileSync(where.claudeMemory, `- Also follow @${join(where.agentDir, 'AGENTS.md')}\n`)
  assert.equal(sharedPiDirections({ ...where, launcher: true }), '', 'by its whole path too')
  writeFileSync(where.claudeMemory, '# Mine\n\nWrite `@~/.pi/agent/AGENTS.md` to import it.\n\n```\n@~/.pi/agent/AGENTS.md\n```\n')
  assert.equal(sharedPiDirections({ ...where, launcher: true }), '- Prove claims.\n', 'Claude Code reads no import in code')
})

test("a run on Claude Code is told the shared Pi directions after hobkin's own, under their heading, and nothing when there are none", () => {
  let shared = ''
  const directions = claudeDirections(workDirections, 'Background directions.', () => shared)
  assert.ok(directions('work-do').endsWith('\n\nWork directions for work-do.'))
  assert.ok(!directions(undefined).includes('Shared Pi Directions'))

  shared = '- Prove claims.\n'
  assert.ok(directions(undefined).endsWith('\n\nBackground directions.\n\n## Shared Pi Directions\n\n- Prove claims.'))
  assert.ok(directions('work-look').endsWith('\n\nWork directions for work-look.\n\n## Shared Pi Directions\n\n- Prove claims.'))
  assert.ok(!claudeDirections(workDirections, 'Background directions.')('work-do').includes('Shared Pi Directions'), 'a caller that passes none shares none')
})
