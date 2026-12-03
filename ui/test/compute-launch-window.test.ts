import { expect, test } from 'bun:test'
import { createElement, useReducer, type ButtonHTMLAttributes } from 'react'
import type { LudicrousState } from '#shared/protocol/ludicrous.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import { SAMPLE_LUDICROUS } from '../src/features/work/ludicrous-sample.ts'
import { sampleTiers } from '../src/features/tiers/sample.ts'
import { lastCompute } from '../src/features/hobkins/last-compute.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

const target = { name: 'studio', workerId: '281062ff-8c17-4cb1-86b6-a0c778b403b1', pairedAt: '2026-12-03T00:00:00.000Z', pairingId: 'a'.repeat(64) }
const machine = { ...target, eligible: true, revoked: false, free: 1, slots: 1, occupied: 0, reachable: true, capabilities: ['durable-chat-v1', 'owned-subagent-v1', 'ludicrous-packet-v1'] }
const cwd = '/project', home = '/test-home'
const state = { home, epoch: 1, link: 'open', snapshot: { work: { projects: [{ name: 'Project', slug: 'project', path: cwd }] } } }
const launches: unknown[][] = []
const command = async (...args: unknown[]) => {
  if (args[0] === 'work.ludicrous.folder') return { clean: true, reason: null }
  launches.push(args)
  return { id: 'a1b2c3d4' }
}
const tiers = { config: sampleTiers, follows: {}, checks: null, receiveHostTiers() {} }
const selectStore = <S>(state: S) => Object.assign((read: (state: S) => unknown) => read(state), { getState: () => state })
const button = ({ children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', { onClick, disabled }, children)
readViews({
  '@base-ui/react/dialog': { Dialog: Object.fromEntries(['Root', 'Portal', 'Popup', 'Backdrop', 'Title', 'Description', 'Close'].map(key => [key, passing])) },
  'motion/react': { motion: stillMotion, AnimatePresence: passing },
  'components/ui/select.tsx': { Select: passing, SelectContent: passing, SelectItem: passing, SelectTrigger: passing, SelectValue: passing },
  'components/ui/button.tsx': { Button: button },
  'app/view-store.ts': { useView: selectStore({ openAgentCanvas() {} }) },
  'app/still.ts': { useStill: () => true, holdStill: (value: unknown) => value },
  'features/hobkins/intro.ts': { introSeen: () => true, markIntroSeen() {} },
  'features/hobkins/store.ts': { useNewHobkin: selectStore({ open: true, last: { cwd, engine: { kind: 'tier', tier: 'mid' } }, closeSheet() {}, remember() {} }) },
  'features/settings/claude-code-store.ts': { readClaudeCode: async () => null, useClaudeCode: selectStore({ state: null }) },
  'features/tiers/store.ts': { useTiers: selectStore(tiers) },
  'features/tiers/models.ts': { useModelChoices: () => [] },
  'lib/host/client.ts': { readTiers: async () => tiers, runCommand: command },
  'lib/host/hooks.ts': { useHost: selectStore(state), useLudicrous: () => null },
  'app/stops.ts': { useStops() {} },
  'features/work/NewProjectSheet.tsx': { NewProjectSheet: () => null },
  'features/work/store.ts': { useWorkView: () => null },
  'features/work/parts.tsx': { Segmented: () => null },
  'features/work/WorldMap.tsx': { IslandLand: () => null, nameStyle: () => ({}), plotStyle: () => ({}), SEA: {}, WEATHER: {} },
  'lib/host/pool.ts': { usePoolVisibility: () => ({ status: 'live', snapshot: { machines: [machine], jobs: [] } }) },
  'lib/host/index.ts': { useHost: selectStore(state), runCommand: command },
})
const { NewHobkin } = await import('../src/features/hobkins/NewHobkin.tsx')

const { LudicrousPage } = await import('../src/features/work/LudicrousScreen.tsx')

type Node = Awaited<ReturnType<typeof mountView>>['container']
function rows(node: Node, tag: string): Node[] { return node.tagName === tag ? [node] : node.childNodes.flatMap(child => rows(child, tag)) }

test('the ⌘N select routes a normal tier to the chosen pairing only after Start and remembers it', async () => {
  launches.length = 0
  const storage = new Map<string, string>()
  const saved = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: saved })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  try {
    const picker = rows(view.container, 'SELECT')[0]!
    const option = picker.options.find(row => row.textContent.includes('studio'))!
    expect(option.attributes.disabled).toBeUndefined()
    await view.change(() => picker.choose(option.attributes.value!))
    const start = rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on studio')!
    expect(start.attributes.disabled).toBeUndefined()
    expect(launches).toEqual([])
    await view.change(() => start.click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, machine: target }]])
    expect(lastCompute({ home, project: cwd, form: 'chat' }, saved)).toEqual({ machine: target, subagents: null })
    const next = await mountView(() => createElement(NewHobkin))
    try {
      expect(rows(next.container, 'BUTTON').some(row => row.textContent === 'Start on studio')).toBe(true)
      const parent = rows(next.container, 'SELECT')[0]!
      const chooseExternalChild = () => rows(next.container, 'SELECT')[1]!.choose(option.attributes.value!)
      await next.change(() => parent.choose('local'))
      await next.change(chooseExternalChild)
      // Choosing the worker chat instead clears the incompatible child grant without sending either request.
      expect(parent.options.find(row => row.attributes.value === option.attributes.value)!.attributes.disabled).toBeUndefined()
      await next.change(() => parent.choose(option.attributes.value!))
      expect(rows(next.container, 'BUTTON').some(row => row.textContent === 'Start on studio')).toBe(true)
      await next.change(() => parent.choose('local'))
      expect(rows(next.container, 'BUTTON').some(row => row.textContent === 'Start on This Mac')).toBe(true)
      await next.change(chooseExternalChild)
      expect(launches).toHaveLength(1)
      await next.change(() => rows(next.container, 'BUTTON').find(row => row.textContent.includes('Start on This Mac · authorize subagents on studio'))!.click())
      expect(launches[1]).toEqual(['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, subagentMachine: target }])
    } finally { await next.unmount() }
  } finally {
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'localStorage')
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Ludicrous planning stays local and Go alone authorizes packet workers for the displayed run', async () => {
  launches.length = 0
  const projects = [{ slug: 'project', name: 'Project', state: 'chosen', kind: 'code' } as WorkProject]
  const start = { slug: 'project', idea: 'A project', folder: { clean: true, reason: null } }
  let phase: LudicrousState = { machine: SAMPLE_LUDICROUS.machine, run: null }
  let redraw: (() => void) | undefined
  const view = await mountView(() => {
    const [, update] = useReducer(n => n + 1, 0)
    redraw = update
    return createElement(LudicrousPage, { state: phase, projects, live: true, start })
  })
  try {
    const picker = rows(view.container, 'SELECT').find(row => row.options.some(option => option.textContent.includes('studio')))!
    expect(picker).toBeDefined()
    await view.change(() => picker.choose(picker.options.find(option => option.textContent.includes('studio'))!.attributes.value!))
    expect(launches).toEqual([])
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === "Let's plan this on This Mac")!.click())
    expect(launches).toEqual([['work.ludicrous.plan', { slug: 'project', idea: 'A project', tier: 50 }]])
    phase = { ...phase, run: { ...SAMPLE_LUDICROUS.run!, id: 'run-1', slug: 'project', phase: 'plan-ready', areas: [], history: [] } }
    await view.change(() => redraw!())
    const approve = rows(view.container, 'BUTTON').find(row => row.textContent === 'Go Ludicrous · packet workers on studio')!
    expect(approve.attributes.disabled).toBeUndefined()
    await view.change(() => approve.click())
    expect(launches[1]).toEqual(['work.ludicrous.go', { answers: {}, runId: 'run-1', workerMachine: target }])
  } finally { await view.unmount() }
})
