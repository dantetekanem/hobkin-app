import { expect, test } from 'bun:test'
import { checkArguments } from '../commands/registry.ts'
import { NATIVE_MAC_ENGINE } from '../protocol/pool.ts'

const machine = { name: 'macbook', workerId: 'c1c7a037-7b55-4c8a-b643-c09016bce890', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
const start = { cwd: '/project', engine: NATIVE_MAC_ENGINE, machine }
const accepted = (change: object = {}) => checkArguments('hobkin.start', { ...start, ...change }).ok

test('a native Mac chat starts on an explicit Gemini model in a project folder', () => {
  expect(NATIVE_MAC_ENGINE).toEqual({ kind: 'antigravity', model: 'gemini-4-neon-high' })
  expect(accepted()).toBe(true)
  expect(accepted({ text: 'Fix the menu', title: 'Menu' })).toBe(true)
  expect(accepted({ engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'high' } })).toBe(true)
})

test('Home is allowed for a native Mac with an explicit Gemini engine, without a workspace', () => {
  expect(accepted({ cwd: '~' })).toBe(true)
  expect(accepted({ cwd: '~', text: 'Pick the project' })).toBe(true)
  expect(accepted({ cwd: '~', workspace: { name: 'demo', source: 'empty', testing: false } })).toBe(false)
  expect(accepted({ cwd: '~', engine: { kind: 'antigravity' } })).toBe(false)
})

test('a native Mac chat refuses a vague engine and every other kind of launch mixed into it', () => {
  for (const engine of [{ kind: 'antigravity' }, { kind: 'antigravity', model: 'default' }, { kind: 'antigravity', model: 'antigravity-orchestrator' }, { kind: 'antigravity', model: 'gemini-' },
    { kind: 'antigravity', model: 'gemini-4-neon', effort: 'extreme' }, { kind: 'claude', model: 'opus' }]) expect(accepted({ engine })).toBe(false)
  expect(accepted({ cwd: 'project' })).toBe(false)
  expect(accepted({ workspace: { name: 'project', source: 'project', testing: false } })).toBe(false)
  expect(accepted({ subagentMachine: machine })).toBe(false)
  expect(accepted({ machine: undefined, subagentMachine: machine })).toBe(false)
  expect(accepted({ mode: 'autoresearch' })).toBe(false)
  expect(accepted({ selectedTier: 'high' })).toBe(false)
  expect(accepted({ machine: { ...machine, pairingId: undefined } })).toBe(false)
})

test('Pi chats on a worker and local Antigravity chats are checked as before', () => {
  expect(accepted({ engine: { kind: 'tier', tier: 'mid' }, workspace: { name: 'project', source: 'project', testing: false } })).toBe(true)
  expect(checkArguments('hobkin.start', { cwd: '/project', engine: { kind: 'tier', tier: 'mid' }, subagentMachine: machine }).ok).toBe(true)
  expect(checkArguments('hobkin.start', { cwd: '~', engine: { kind: 'antigravity' } }).ok).toBe(true)
})
