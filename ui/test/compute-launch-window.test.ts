import { expect, test } from 'bun:test'
import { createElement, useReducer, type ButtonHTMLAttributes, type ChangeEvent, type InputHTMLAttributes } from 'react'
import type { LudicrousState } from '#shared/protocol/ludicrous.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import type { SheetPrompt } from '../src/features/hobkins/store.ts'
import { SAMPLE_LUDICROUS } from '../src/features/work/ludicrous-sample.ts'
import { sampleTiers } from '../src/features/tiers/sample.ts'
import { lastCompute } from '../src/features/hobkins/last-compute.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

const target = { name: 'studio', workerId: '281062ff-8c17-4cb1-86b6-a0c778b403b1', pairedAt: '2026-12-03T00:00:00.000Z', pairingId: 'a'.repeat(64) }
const machine = { ...target, eligible: true, revoked: false, free: 1, slots: 1, occupied: 0, reachable: true, capabilities: ['durable-chat-v1', 'workspace-chat-v1', 'test-chat-v1', 'owned-subagent-v1', 'ludicrous-packet-v1'] }
const cwd = '/project', home = '/test-home'
const state = { home, epoch: 1, link: 'open', snapshot: { work: { projects: [{ name: 'Project', slug: 'project', path: cwd }] } } }
const launches: unknown[][] = []
const inventory: (string | undefined)[] = []
let workerFolder: InputHTMLAttributes<HTMLInputElement> | undefined
const last = { cwd, engine: { kind: 'tier', tier: 'mid' } }
const opened: string[] = []
const sheet = { open: true, last, prompt: null as SheetPrompt | null, closeSheet() {}, remember() {}, rememberAuto() {} }
const command = async (...args: unknown[]) => {
  if (args[0] === 'work.ludicrous.folder') return { clean: true, reason: null }
  launches.push(args)
  return args[0] === 'hobkin.auto' ? { kind: 'started', id: 'a1b2c3d4', run: 'first' } : { id: 'a1b2c3d4' }
}
const tiers = { config: sampleTiers, follows: {}, checks: null, receiveHostTiers() {} }
const selectStore = <S>(state: S) => Object.assign((read: (state: S) => unknown) => read(state), { getState: () => state })
const button = ({ children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', { onClick, disabled }, children)
readViews({
  '@base-ui/react/dialog': { Dialog: Object.fromEntries(['Root', 'Portal', 'Popup', 'Backdrop', 'Title', 'Description', 'Close'].map(key => [key, passing])) },
  'motion/react': { motion: stillMotion, AnimatePresence: passing },
  'components/ui/select.tsx': { Select: passing, SelectContent: passing, SelectItem: passing, SelectTrigger: (props: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', props), SelectValue: passing },
  'components/ui/button.tsx': { Button: button },
  'components/ui/input.tsx': { Input: (props: InputHTMLAttributes<HTMLInputElement>) => {
    workerFolder = props
    return createElement('input', props)
  } },
  'app/view-store.ts': { useView: selectStore({ openAgentCanvas(id: string) { opened.push(id) } }) },
  'app/still.ts': { useStill: () => true, holdStill: (value: unknown) => value },
  'features/hobkins/intro.ts': { introSeen: () => true, markIntroSeen() {} },
  'features/hobkins/store.ts': { useNewHobkin: selectStore(sheet) },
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
  'lib/host/pool.ts': { usePoolVisibility: (project?: string, enabled = true) => {
    if (!enabled) return { status: 'unavailable', snapshot: null }
    inventory.push(project)
    return { status: 'live', snapshot: { machines: [{ ...machine, eligible: !!project }], jobs: [] } }
  } },
  'lib/host/index.ts': { useHost: selectStore(state), runCommand: command },
})
const { NewHobkin } = await import('../src/features/hobkins/NewHobkin.tsx')

const { LudicrousPage } = await import('../src/features/work/LudicrousScreen.tsx')

type Node = Awaited<ReturnType<typeof mountView>>['container']
function rows(node: Node, tag: string): Node[] { return node.tagName === tag ? [node] : node.childNodes.flatMap(child => rows(child, tag)) }

function checkbox(node: Node, name: string): Node {
  const label = rows(node, 'LABEL').find(row => row.textContent.trim().startsWith(name))
  const input = label && rows(label, 'INPUT').find(row => row.type === 'checkbox')
  if (!input) throw Error(`Missing checkbox: ${name}`)
  return input
}

async function manual(view: Awaited<ReturnType<typeof mountView>>) {
  await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === 'Manual')!.click())
}

test('⌘N sends the first prompt directly from Auto, without a source picker or a grant from a different home', async () => {
  launches.length = opened.length = inventory.length = 0
  let cleared = 0
  sheet.prompt = { text: 'Read Project', images: 0, onStarted: () => { cleared++ } }
  let redraw: () => void
  const view = await mountView(() => {
    const [, update] = useReducer(n => n + 1, 0)
    redraw = update
    return createElement(NewHobkin)
  })
  try {
    expect(rows(view.container, 'SELECT')).toEqual([])
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    expect(checkbox(view.container, 'Use external compute').checked).toBe(true)
    state.home = '/another-home'
    await view.change(() => redraw())
    expect(checkbox(view.container, 'Use external compute').checked).toBe(false)
    expect(launches).toEqual([])
    expect(inventory).toEqual([])
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === 'Send')!.click())
    expect(launches).toHaveLength(1)
    expect(launches[0]).toMatchObject(['hobkin.auto', { text: 'Read Project', allowExternal: false }])
    expect(opened).toHaveLength(1)
    expect(opened[0]).toContain('a1b2c3d4')
    expect(cleared).toBe(1)
  } finally { await view.unmount(); sheet.prompt = null; state.home = home }
})

test('the ⌘N checkbox reveals workers without launching and Start uses the chosen pairing', async () => {
  launches.length = 0
  inventory.length = 0
  last.cwd = '~'
  const storage = new Map<string, string>()
  const saved = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: saved })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  await manual(view)
  try {
    expect(inventory).toEqual([])
    expect(rows(view.container, 'SELECT')).toHaveLength(0)
    expect(checkbox(view.container, 'Use external compute').checked).toBe(false)
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    expect(checkbox(view.container, 'Use external compute').checked).toBe(true)
    const picker = rows(view.container, 'SELECT')[0]!
    expect(picker.options.some(row => row.textContent.includes('This Mac'))).toBe(false)
    expect(rows(view.container, 'BUTTON').some(row => row.textContent === 'Start on studio' && row.attributes.disabled === undefined)).toBe(true)
    expect(rows(view.container, 'BUTTON').find(row => row.attributes['aria-label'] === 'Folder')?.attributes.disabled).not.toBeUndefined()
    expect(rows(view.container, 'SELECT')).toHaveLength(2)
    expect(workerFolder?.['aria-label']).toBe('Worker folder name')
    await view.change(() => workerFolder!.onChange!({ target: { value: 'custom_WORK' } } as ChangeEvent<HTMLInputElement>))
    const testing = checkbox(view.container, 'Allow builds and tests')
    expect(testing.checked).toBe(false)
    await view.change(() => testing.click())
    await view.change(() => workerFolder!.onChange!({ target: { value: 'sample-app' } } as ChangeEvent<HTMLInputElement>))
    expect(testing.checked).toBe(false) // A different workspace needs its own test permission.
    await view.change(() => testing.click())
    const start = rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on studio')!
    expect(start.attributes.disabled).toBeUndefined()
    expect(launches).toEqual([])
    await view.change(() => start.click())
    const workspace = { name: 'sample-app', source: 'empty' as const, testing: false }
    expect(launches).toEqual([['hobkin.start', { cwd: '~', engine: { kind: 'tier', tier: 'mid' }, machine: target, workspace: { ...workspace, testing: true } }]])
    expect(lastCompute({ home, project: null, form: 'chat' }, saved)).toEqual({ machine: target, subagents: null, workspace })
    const next = await mountView(() => createElement(NewHobkin))
    await manual(next)
    try {
      expect(rows(next.container, 'BUTTON').some(row => row.textContent === 'Start on This Mac')).toBe(true)
      await next.change(() => checkbox(next.container, 'Use external compute').click())
      expect(rows(next.container, 'BUTTON').some(row => row.textContent === 'Start on studio')).toBe(true)
      const custom = rows(next.container, 'INPUT').find(row => row.attributes['aria-label'] === 'Worker folder name')!
      expect(custom.value).toBe('sample-app')
      expect(checkbox(next.container, 'Allow builds and tests').checked).toBe(false)
      await next.change(() => rows(next.container, 'SELECT')[1]!.choose(cwd))
      expect(inventory.at(-1)).toBe(cwd)
      expect(launches).toHaveLength(1)
      await next.change(() => checkbox(next.container, 'Use external compute').click())
      expect(checkbox(next.container, 'Use external compute').checked).toBe(false)
      expect(rows(next.container, 'SELECT')).toHaveLength(0)
      expect(rows(next.container, 'BUTTON').find(row => row.attributes['aria-label'] === 'Folder')?.attributes.disabled).toBeUndefined()
      await next.change(() => rows(next.container, 'BUTTON').find(row => row.textContent === 'Start on This Mac')!.click())
      expect(launches[1]).toEqual(['hobkin.start', { cwd: '~', engine: { kind: 'tier', tier: 'mid' } }])
    } finally { await next.unmount() }
  } finally {
    await view.unmount()
    last.cwd = cwd
    Reflect.deleteProperty(globalThis, 'localStorage')
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('checking external compute on Home shows the sole older worker without enabling Start on either machine', async () => {
  launches.length = 0
  last.cwd = '~'
  const previous = machine.capabilities
  machine.capabilities = []
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  await manual(view)
  try {
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    const picker = rows(view.container, 'SELECT')[0]!
    expect(picker.options.some(row => row.textContent.includes('This Mac'))).toBe(false)
    expect(picker.options.some(row => row.textContent.includes('studio') && row.attributes.disabled === undefined)).toBe(true)
    const start = rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on studio')!
    expect(start.attributes.disabled).toBeDefined()
    expect(view.container.textContent).toContain('Update studio to start a chat there.')
    await view.change(() => start.click())
    expect(launches).toEqual([])
  } finally {
    machine.capabilities = previous
    last.cwd = cwd
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a file-only worker can start from Home but cannot authorize project commands', async () => {
  launches.length = 0
  last.cwd = '~'
  const capabilities = machine.capabilities
  machine.capabilities = capabilities.filter(role => role !== 'test-chat-v1')
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  await manual(view)
  try {
    const { container, change } = view
    await change(() => checkbox(container, 'Use external compute').click())
    const picker = rows(container, 'SELECT')[0]!
    await change(() => picker.choose(picker.options.find(row => row.textContent.includes('studio'))!.attributes.value!))
    const testing = checkbox(container, 'Allow builds and tests')
    expect(testing.attributes.disabled).toBeDefined()
    await change(() => testing.click())
    expect(testing.checked).toBe(false)
    expect(launches).toEqual([])
    await change(() => rows(container, 'BUTTON').find(row => row.textContent === 'Start on studio')!.click())
    expect(launches[0]?.[1]).toMatchObject({ cwd: '~', machine: target, workspace: { source: 'empty', testing: false } })
  } finally {
    machine.capabilities = capabilities
    last.cwd = cwd
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a committed source and local project helper use different explicit routes', async () => {
  launches.length = 0
  last.cwd = cwd
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  await manual(view)
  try {
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    await view.change(() => checkbox(view.container, 'Use only for subagents').click())
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on This Mac · authorize subagents on studio')!.click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, subagentMachine: target }]])
  } finally { await view.unmount() }
  const seeded = await mountView(() => createElement(NewHobkin))
  await manual(seeded)
  try {
    await seeded.change(() => checkbox(seeded.container, 'Use external compute').click())
    const picker = rows(seeded.container, 'SELECT')[0]!
    await seeded.change(() => picker.choose(picker.options.find(row => row.textContent.includes('studio'))!.attributes.value!))
    const testing = checkbox(seeded.container, 'Allow builds and tests')
    await seeded.change(() => testing.click())
    expect(testing.checked).toBe(true)
    await seeded.change(() => rows(seeded.container, 'SELECT')[1]!.choose(cwd))
    expect(testing.checked).toBe(false) // Permission for an empty folder does not cover running a different project.
    expect(launches).toHaveLength(1)
    await seeded.change(() => rows(seeded.container, 'BUTTON').find(row => row.textContent === 'Start on studio')!.click())
    expect(launches[1]).toEqual(['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, machine: target, workspace: { name: 'workspace', source: 'project', testing: false } }])
  } finally {
    await seeded.unmount()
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
