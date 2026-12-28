import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { test } from 'node:test'
import { createStore } from 'zustand/vanilla'
import { NORTHERN_LIGHTS, NORTHERN_LIGHTS_SCENE } from '#shared/protocol/northern-lights.ts'
import type { HostState } from '../src/lib/host/state.ts'

// No browser, host connection or app startup: the real theme code against a tiny DOM and a host that records commands.
class FakeElement {
  textContent = ''
  id = ''
  gone = false
  inert = false
  attributes = new Map<string, string>()
  style: Record<string, string> = {}
  contentWindow = { postMessage() {} }
  setAttribute(name: string, value: string) {
    this.attributes.set(name, value)
  }
  remove() {
    this.gone = true
  }
}

test("Northern lights is the app's own theme: it comes back after a restart, is told to the host by name, and leaves nothing behind", async () => {
  const properties = new Map<string, string>()
  const classes = new Set(['dark'])
  const root = {
    dataset: { motion: 'still' } as Record<string, string>,
    style: { setProperty: (key: string, value: string) => void properties.set(key, value), removeProperty: (key: string) => void properties.delete(key) },
    classList: { contains: (name: string) => classes.has(name), toggle: (name: string, on: boolean) => (on ? classes.add(name) : classes.delete(name)) },
    hasAttribute: () => false,
  }
  // What a window that was closed on Northern lights left in its storage.
  const saved = new Map([['hobkin-base-theme', 'northern-lights'], ['hobkin-theme', 'dark']])
  const ran: [string, unknown][] = []
  const sheets: FakeElement[] = []
  const frames: FakeElement[] = []
  const hostStore = createStore<Pick<HostState, 'link' | 'home' | 'epoch' | 'appearance' | 'themes'>>()(() => ({ link: 'open', home: '/fake/lights', epoch: 1, appearance: null, themes: null }))
  Object.assign(globalThis, {
    window: globalThis,
    HTMLStyleElement: FakeElement,
    MutationObserver: class { observe() {} disconnect() {} },
    document: Object.assign(new EventTarget(), {
      documentElement: root,
      visibilityState: 'visible',
      getElementById: (id: string) => sheets.find((sheet) => sheet.id === id) ?? null,
      createElement: () => new FakeElement(),
      head: { append: (element: FakeElement) => void sheets.push(element) },
      body: { append: (element: FakeElement) => void frames.push(element) },
    }),
    matchMedia: () => ({ matches: true, addEventListener() {}, removeEventListener() {} }),
    localStorage: { getItem: (key: string) => saved.get(key) ?? null, setItem: (key: string, value: string) => void saved.set(key, value), removeItem: (key: string) => void saved.delete(key) },
  })
  mock.module('@/lib/host/client.ts', () => ({
    hostStore,
    getLiveHostAddress: () => ({ url: 'ws://127.0.0.1:5188', token: 'secret' }),
    runCommand: async (name: string, args: unknown) => (ran.push([name, args]), name === 'appearance.scene-code' ? { ...(args as object), code: 'return () => {}' } : { ok: true }),
  }))
  const settle = () => new Promise((resolve) => setImmediate(resolve))
  const { palette, style } = NORTHERN_LIGHTS
  try {
    const { setThemeChoice } = await import('../src/app/theme.ts')
    const { baseTheme } = await import('../src/app/base-theme.ts')
    const { useSettings } = await import('../src/features/settings/store.ts')
    await settle()
    assert.equal(properties.get('--hb-custom-bg'), palette.background, 'the first paint of a restart has its colors')
    assert.equal(properties.get('--hb-glow'), style.colors!.glow, 'still, it shows the colors it starts from')
    assert.equal(root.dataset.palette, 'custom')
    assert.equal(root.dataset.northernLights, '')
    assert.match(sheets[0]!.textContent, /var\(--hb-glow\)/)
    assert.equal(frames.length, 1)
    assert.equal(frames[0]!.attributes.get('src'), 'http://127.0.0.1:5188/theme-scene')
    assert.deepEqual(ran, [['appearance.scene-code', { id: NORTHERN_LIGHTS_SCENE }]], 'showing what was saved tells the host nothing')

    setThemeChoice('dark')
    assert.deepEqual([...properties.keys()], ['--hb-opacity'], 'none of its colors stay')
    assert.equal(root.dataset.palette, undefined)
    assert.equal(root.dataset.northernLights, undefined)
    assert.equal(sheets[0]!.textContent, '')
    assert.equal(frames[0]!.gone, true)
    assert.deepEqual(ran.at(-1), ['appearance.use', { theme: 'dark' }])

    setThemeChoice('northern-lights')
    await settle()
    assert.equal(baseTheme.getState(), 'northern-lights')
    assert.equal(useSettings.getState().customTheme, false, 'it is not a custom theme')
    assert.deepEqual([saved.get('hobkin-base-theme'), saved.get('hobkin-theme')], ['northern-lights', 'dark'])
    assert.equal(properties.get('--hb-custom-accent'), palette.accent)
    assert.equal(frames.length, 2)
    assert.deepEqual(ran.filter(([name]) => name === 'appearance.use').at(-1), ['appearance.use', { theme: 'northern-lights' }])

    // hobkin puts the app on it too.
    setThemeChoice('light')
    hostStore.setState({ appearance: { id: 5, name: null, palette, use: 'northern-lights' } })
    assert.equal(properties.get('--hb-custom-bg'), palette.background)
    assert.deepEqual([classes.has('dark'), classes.has('light')], [true, false])
    assert.equal(root.dataset.northernLights, '')

    hostStore.setState({ appearance: { id: 6, name: 'Northern lights', palette, style } })
    assert.equal(useSettings.getState().customTheme, true)
    assert.equal(root.dataset.northernLights, undefined, 'a kept copy is not the built-in theme')
  } finally {
    mock.restore()
  }
})
