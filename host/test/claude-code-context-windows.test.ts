import assert from 'node:assert/strict'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import type { AgentContext } from '#shared/protocol/context.ts'
import { ContextWindows } from '../src/claude-code/context-windows.ts'
import { temporaryDirectory } from './support.ts'

const OPUS = 'claude-opus-4-6[1m]'
const claude = (tokens: number | null, window: number | null, more: Partial<AgentContext> = {}): AgentContext => ({ engine: 'claude', tokens, window, auto: true, ...more })

test('a session reads the window the last session on its model reported until it reports its own, which a restart remembers', (t) => {
  const root = temporaryDirectory(t)
  const windows = new ContextWindows(root)
  assert.deepEqual(windows.reading(OPUS, claude(143_000, null)), claude(143_000, null), 'with none remembered it reads the tokens alone, as before')
  assert.deepEqual(windows.reading(OPUS, claude(717_100, 1_000_000)), claude(717_100, 1_000_000), 'a window it reports is its own')

  const restarted = new ContextWindows(root)
  assert.deepEqual(restarted.reading(OPUS, claude(143_000, null)), claude(143_000, 1_000_000, { windowRemembered: true }),
    'the next session on its model, after a restart too, reads that window, marked as remembered')
  assert.deepEqual(restarted.reading('claude-opus-4-6', claude(143_000, null)), claude(143_000, null), 'a model is remembered by the name its session gives it')
  assert.deepEqual(restarted.reading(null, claude(143_000, null)), claude(143_000, null), 'a session that has not named its model takes none')

  assert.deepEqual(restarted.reading(OPUS, claude(150_000, 200_000)), claude(150_000, 200_000), 'its own window replaces the remembered one')
  assert.deepEqual(new ContextWindows(root).reading(OPUS, claude(1, null)), claude(1, 200_000, { windowRemembered: true }), 'and is the one remembered next')
})

test('a file that cannot be read remembers nothing, and one that cannot be written fails nothing', (t) => {
  const root = temporaryDirectory(t)
  new ContextWindows(root).reading(OPUS, claude(1, 1_000_000))
  writeFileSync(join(root, 'client', 'context-windows.json'), '{ not json')
  assert.deepEqual(new ContextWindows(root).reading(OPUS, claude(5, null)), claude(5, null))

  // Its folder is a file, so nothing can be saved in it.
  const blocked = temporaryDirectory(t)
  writeFileSync(join(blocked, 'client'), '')
  const windows = new ContextWindows(blocked)
  assert.deepEqual(windows.reading(OPUS, claude(5, 1_000_000)), claude(5, 1_000_000))
  assert.deepEqual(windows.reading(OPUS, claude(5, null)), claude(5, 1_000_000, { windowRemembered: true }), 'the host remembers it until it restarts')
})
