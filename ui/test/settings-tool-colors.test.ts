import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createJSONStorage } from 'zustand/middleware'
import { colorOfTool, defaultToolColor, readToolColors } from '../src/features/settings/tool-colors.ts'

test('tool colors have theme-aware defaults and exact normalized overrides', () => {
  assert.notEqual(defaultToolColor('read', 'light'), defaultToolColor('read', 'dark'))
  assert.match(colorOfTool({}, 'Read')!, /^light-dark\(/)
  assert.equal(colorOfTool({ bash: '#112233' }, 'Bash'), '#112233')
  assert.equal(colorOfTool({ bash: '#112233' }, 'read'), defaultToolColor('read'))
  // A tool with no color of its own takes the color of the words around it.
  assert.equal(colorOfTool({}, 'unknown_tool'), undefined)
  assert.deepEqual(readToolColors({ Bash: '#ABCDEF', read: 'url(test)', ls: null, 'invalid name': '#ffffff' }), { bash: '#abcdef' })
})

test('commands are not colored, and edit, read and write share the green of a search', () => {
  assert.equal(colorOfTool({}, 'bash'), undefined)
  for (const tool of ['edit', 'read', 'write']) {
    assert.equal(defaultToolColor(tool, 'light'), defaultToolColor('search', 'light'), tool)
    assert.equal(defaultToolColor(tool, 'dark'), defaultToolColor('search', 'dark'), tool)
  }
})

test('tool name overrides persist, rehydrate and reset separately', async () => {
  const previousWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const storage = new Map<string, string>([['hobkin-client-settings', JSON.stringify({ version: 6, state: {} })]])
  const localStorage = {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, value) },
    removeItem: (key: string) => { storage.delete(key) },
  }
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage } })
  const { useSettings } = await import('../src/features/settings/store.ts')
  const initial = useSettings.getState()
  const previousStorage = useSettings.persist.getOptions().storage
  useSettings.persist.setOptions({ storage: createJSONStorage(() => localStorage) })
  try {
    await useSettings.persist.rehydrate()
    assert.deepEqual(useSettings.getState().toolColors, {})
    initial.setToolColor('Bash', '#ABCDEF')
    initial.setToolColor('mcp__example', '#010203')
    initial.setToolColor('read', 'red')
    assert.deepEqual(JSON.parse(storage.get('hobkin-client-settings')!).state.toolColors, { bash: '#abcdef', mcp__example: '#010203' })
    await useSettings.persist.rehydrate()
    assert.equal(colorOfTool(useSettings.getState().toolColors, 'bash'), '#abcdef')
    initial.resetToolColor('Bash')
    await useSettings.persist.rehydrate()
    assert.deepEqual(useSettings.getState().toolColors, { mcp__example: '#010203' })
    initial.resetToolColors()
    await useSettings.persist.rehydrate()
    assert.deepEqual(useSettings.getState().toolColors, {})
  } finally {
    useSettings.setState(initial)
    useSettings.persist.setOptions({ storage: previousStorage })
    if (previousWindow) Object.defineProperty(globalThis, 'window', previousWindow)
    else Reflect.deleteProperty(globalThis, 'window')
  }
})
