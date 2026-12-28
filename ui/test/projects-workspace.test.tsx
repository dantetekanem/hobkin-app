import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { type ComponentProps } from 'react'
import { blankProject, makeItem } from '../src/features/projects/model.ts'
import { mountView, passing, readViews } from './view-draws.ts'

const art = makeItem('one', 'Note', { title: 'Exterior', path: '', body: 'At dusk' }, 1)
const demo = { ...blankProject('demo', 'Demo', '/Film', ''), items: [art], board: [art.id] }
const data = new Map<string, string>()
const lookups: string[] = []
const before = Object.getOwnPropertyDescriptor(globalThis, 'window')
after(() => { if (before) Object.defineProperty(globalThis, 'window', before); else Reflect.deleteProperty(globalThis, 'window') })
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: {
  getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => data.set(key, value),
} } })
readViews({
  '@base-ui/react/dialog': { Dialog: { Title: passing } },
  'components/ui/button.tsx': { Button: ({ variant: _v, size: _s, ...props }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} /> },
  'features/projects/Connections.tsx': { Agents: passing, WorkConnection: passing },
  'features/projects/Editors.tsx': { MaterialEditor: passing, ProjectEditor: passing },
  'features/projects/Tables.tsx': { Tables: passing },
  'features/viewer/use-file.ts': { useFile: () => ({ status: 'loading' }) },
  'features/viewer/shown-file.ts': { loadShown: async () => ({ kind: 'link' }), whenNearView: () => () => {} },
  'lib/host/index.ts': { useHost: () => '/test-home', runCommand: async (name: string) => { lookups.push(name); return { folder: '/home/demo/Film' } } },
})
const { Workspace } = await import('../src/features/projects/Projects.tsx')

test('the board resolves home once for agent matching, not on every view change', async () => {
  const page = await mountView(() => <Workspace home="three" initial={{ ...demo, root: '~/Film' }} reviews={null} onClose={() => {}} />, true)
  try {
    assert.deepEqual(lookups, [])
    for (const name of ['Agents', 'Storyboard', 'Agents']) {
      const button = page.container.querySelectorAll('button').find(b => b.textContent.includes(name))
      assert.ok(button)
      await page.change(() => button.click())
    }
    assert.deepEqual(lookups, ['work.project.look'])
  } finally { await page.unmount() }
})

test('reviews survive closing the workspace, are scoped to the host, and route back to the same material', async () => {
  const open = (home: string) => mountView(() => <Workspace home={home} initial={demo} reviews={null} onClose={() => {}} />, true)
  const first = await open('one')
  try {
    const button = first.container.querySelector('button[aria-label="Keep"]')!
    await first.change(() => button.click())
    assert.equal(String(button.getAttribute('aria-pressed')), 'true')
  } finally { await first.unmount() }
  const other = await open('two')
  try { assert.equal(String(other.container.querySelector('button[aria-label="Keep"]')?.getAttribute('aria-pressed')), 'false') }
  finally { await other.unmount() }
  const again = await open('one')
  try {
    assert.equal(String(again.container.querySelector('button[aria-label="Keep"]')?.getAttribute('aria-pressed')), 'true')
    const click = async (name: string) => {
      const button = again.container.querySelectorAll('button').find(button => button.textContent.includes(name))
      assert.ok(button, name)
      await again.change(() => button.click())
    }
    await click('Reviews')
    await click('Kept')
    await click('Exterior')
    assert.ok(again.container.querySelector('button[aria-label="Keep"]'))
  } finally { await again.unmount() }
})
