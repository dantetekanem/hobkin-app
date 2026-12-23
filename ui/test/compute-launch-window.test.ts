import { expect, test } from 'bun:test'
import { createElement, useReducer, type ButtonHTMLAttributes, type ReactNode, type Ref } from 'react'
import type { LudicrousState } from '#shared/protocol/ludicrous.ts'
import type { WorkProject } from '#shared/protocol/work.ts'
import { SAMPLE_LUDICROUS } from '../src/features/work/ludicrous-sample.ts'
import { sampleTiers } from '../src/features/tiers/sample.ts'
import { lastCompute } from '../src/features/hobkins/last-compute.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

const target = { name: 'studio', workerId: '281062ff-8c17-4cb1-86b6-a0c778b403b1', pairedAt: '2026-12-03T00:00:00.000Z', pairingId: 'a'.repeat(64) }
const machine = { ...target, eligible: true, revoked: false, free: 1, slots: 1, occupied: 0, reachable: true, capabilities: ['durable-chat-v1', 'workspace-chat-v1', 'test-chat-v1', 'owned-subagent-v1', 'ludicrous-packet-v1'] }
const macTarget = { name: 'macbook', workerId: '0b0f4c55-6a0d-4a2e-9f5e-0f7f1f1f2a11', pairedAt: '2026-12-20T00:00:00.000Z', pairingId: 'c'.repeat(64) }
const mac = { ...machine, ...macTarget, capabilities: ['native-mac-v1'] }
/** What the pool reports. Every machine is allowed for a project and none for Home. */
const pool = { machines: [machine] }
const cwd = '/project', home = '/test-home'
const state = { home, epoch: 1, link: 'open', models: null as { models: unknown[] } | null, snapshot: { work: { projects: [{ name: 'Project', slug: 'project', path: cwd }] } } }
const launches: unknown[][] = []
const remembered: unknown[][] = []
const selectedEngines: unknown[] = []
const openedChats: string[] = []
const inventory: (string | undefined)[] = []
let chooseFolder: ((value: string) => void) | undefined
const last: { cwd: string; engine: import('../src/features/hobkins/rules.ts').EngineChoice } = { cwd, engine: { kind: 'tier', tier: 'mid' } }
const claudeCode = { status: { installed: true }, settings: { tiers: { max: { model: 'opus', effort: 'max' } } } }
const claudeStore = { state: claudeCode as typeof claudeCode | null }
const antigravityStore = { state: null as { status: { installed: boolean; models?: { id: string; name: string; efforts: readonly string[] }[] }; settings: Record<string, unknown> } | null }
const sheet = { open: true, last, routes: null as { home: string; claude: { installed: boolean; tiers: typeof claudeCode.settings.tiers } } | null,
  closeSheet() {}, remember(...args: unknown[]) { remembered.push(args) }, selectEngine(engine: unknown) { selectedEngines.push(engine) }, cacheRoutes() {} }
const models = [{ id: 'openai/gpt', name: 'GPT', provider: 'OpenAI', efforts: ['medium'] }]
let settingsRead = Promise.resolve()
const command = async (...args: unknown[]) => {
  if (args[0] === 'work.ludicrous.folder') return { clean: true, reason: null }
  launches.push(args)
  return { id: 'a1b2c3d4' }
}
const tiers = { config: sampleTiers, follows: {}, checks: null, receiveHostTiers() {} }
const selectStore = <S>(state: S) => Object.assign((read: (state: S) => unknown) => read(state), { getState: () => state })
const button = ({ ref, children, onClick, disabled }: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) => createElement('button', { ref, onClick, disabled }, children)
readViews({
  '@base-ui/react/dialog': { Dialog: Object.fromEntries(['Root', 'Portal', 'Popup', 'Backdrop', 'Title', 'Description', 'Close'].map(key => [key, passing])) },
  'motion/react': { motion: stillMotion, AnimatePresence: passing },
  'components/ui/select.tsx': {
    Select: ({ children, items, onValueChange }: { children?: ReactNode; items?: { value: string }[]; onValueChange?: (value: string) => void }) => {
      if (items?.some(item => item.value === '~')) chooseFolder = onValueChange
      return createElement('div', {}, children)
    },
    SelectContent: passing, SelectItem: passing, SelectTrigger: (props: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', props), SelectValue: passing,
  },
  'components/ui/button.tsx': { Button: button },
  'app/view-store.ts': { useView: selectStore({ openAgentCanvas(id: string) { openedChats.push(id) } }) },
  'app/still.ts': { useStill: () => true, holdStill: (value: unknown) => value },
  'features/hobkins/intro.ts': { introSeen: () => true, markIntroSeen() {} },
  'features/hobkins/store.ts': { useNewHobkin: selectStore(sheet) },
  'features/settings/claude-code-store.ts': { readClaudeCode: () => settingsRead, useClaudeCode: selectStore(claudeStore) },
  'features/settings/antigravity-store.ts': { readAntigravity: async () => null, useAntigravity: selectStore(antigravityStore) },
  'features/tiers/store.ts': { useTiers: selectStore(tiers) },
  'features/tiers/models.ts': { useModelChoices: () => models },
  'lib/host/client.ts': { hostStore: { getState: () => state }, readTiers: async () => tiers, runCommand: command },
  'lib/host/hooks.ts': { useHost: selectStore(state), useLudicrous: () => null },
  'app/stops.ts': { useStops() {} },
  'features/work/NewProjectSheet.tsx': { NewProjectSheet: () => null },
  'features/work/store.ts': { useWorkView: () => null },
  'features/work/parts.tsx': { Segmented: () => null },
  'features/work/WorldMap.tsx': { IslandLand: () => null, nameStyle: () => ({}), plotStyle: () => ({}), SEA: {}, WEATHER: {} },
  'lib/host/pool.ts': { usePoolVisibility: (project?: string, enabled = true) => {
    if (!enabled) return { status: 'unavailable', snapshot: null }
    inventory.push(project)
    return { status: 'live', snapshot: { machines: pool.machines.map(row => ({ ...row, eligible: !!project })), jobs: [] } }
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

test('Enter starts the remembered tier exactly once while model settings are still being read', async () => {
  let finish!: () => void
  settingsRead = new Promise(resolve => { finish = resolve })
  last.engine = { kind: 'tier', tier: 'high' }
  launches.length = 0
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  const original = Object.getOwnPropertyDescriptor(globalThis, 'Element')
  Object.defineProperty(globalThis, 'Element', { configurable: true, value: class {} })
  try {
    await view.change(() => rows(view.container, 'FORM')[0]!.press('Enter'))
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'high' } }]])
    await view.change(finish)
    expect(launches).toHaveLength(1)
  } finally {
    finish()
    settingsRead = Promise.resolve()
    last.engine = { kind: 'tier', tier: 'mid' }
    await view.unmount()
    if (original) Object.defineProperty(globalThis, 'Element', original)
    else Reflect.deleteProperty(globalThis, 'Element')
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a saved tier still starts on Claude after reload, and a fresh removal disables that launch', async () => {
  last.engine = { kind: 'tier', tier: 'max' }
  sheet.routes = { home, claude: { installed: true, tiers: claudeCode.settings.tiers } }
  claudeStore.state = null
  launches.length = 0
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const open = () => mountView(() => createElement(NewHobkin))
  try {
    let view = await open()
    const button = () => rows(view.container, 'BUTTON').find(row => row.textContent === 'Start Claude Code on This Mac')!
    try {
      await view.change(() => button().click())
      expect(launches).toEqual([['hobkin.start', { cwd, selectedTier: 'max', engine: { kind: 'claude', model: 'opus', effort: 'max' } }]])
    } finally { await view.unmount() }
    claudeStore.state = { ...claudeCode, status: { installed: false } }
    view = await open()
    try {
      expect(button().attributes.disabled).toBeDefined()
      expect(view.container.textContent).toContain('Claude Code is not installed.')
    } finally { await view.unmount() }
  } finally {
    last.engine = { kind: 'tier', tier: 'mid' }
    sheet.routes = null
    claudeStore.state = claudeCode
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('a remembered custom model can start before the list arrives, but not after the host removes it', async () => {
  const kept = { kind: 'pi', model: 'openai/gpt', effort: 'medium' } as const
  last.engine = kept
  const known = models.splice(0)
  launches.length = 0
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  try {
    for (const listed of [false, true]) {
      state.models = listed ? { models: [] } : null
      const view = await mountView(() => createElement(NewHobkin))
      try {
        const start = rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on This Mac')!
        expect(start.attributes.disabled !== undefined).toBe(listed)
        await view.change(() => start.click())
        expect(launches).toEqual([['hobkin.start', { cwd, engine: kept, selectedTier: null }]])
      } finally { await view.unmount() }
    }
  } finally {
    last.engine = { kind: 'tier', tier: 'mid' }
    models.push(...known)
    state.models = null
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Use external compute adds one worker choice beside it, no rows below, and the chosen Folder is what the worker gets', async () => {
  launches.length = 0
  inventory.length = 0
  openedChats.length = 0
  const storage = new Map<string, string>()
  const saved = { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: saved })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  try {
    expect(inventory).toEqual([])
    const currentHint = () => JSON.parse(rows(view.container, 'FORM')[0]!.attributes['data-launch-hints']!)
    expect(currentHint()).toEqual({form:'chat',engine:'tier',tier:'mid',folder:'project',machine:'local',subagents:'local',workspace:'absent',source:'none',admission:'not observed'})
    expect(rows(view.container, 'BUTTON').find(row => row.attributes['aria-label'] === 'Folder')).toBeDefined()
    expect(chooseFolder).toBeDefined()
    await view.change(() => chooseFolder!(cwd))
    expect(rows(view.container, 'SELECT')).toHaveLength(0)
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    // The one choice sits on the checkbox's own row, so the sheet keeps its height.
    expect(rows(view.container, 'SELECT')).toHaveLength(1)
    const worker = rows(view.container, 'SELECT')[0]!
    expect(worker.options.map(option => option.textContent)).toEqual(['Choose a worker', 'studio', 'studio · builds and tests', 'This Mac · subagents on studio'])
    // One compatible pairing is selected without an extra click, and the footer says what it gets.
    const startOnWorker = rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on studio')
    expect(startOnWorker).toBeDefined()
    expect(startOnWorker!.attributes.disabled).toBeUndefined()
    expect(view.container.textContent).toContain('the committed files of Project')
    expect(currentHint()).toEqual({form:'chat',engine:'tier',tier:'mid',folder:'project',machine:'named',subagents:'local',workspace:'present',source:'project',admission:'not observed'})
    expect(JSON.stringify(currentHint())).not.toContain('studio')
    expect(launches).toEqual([])
    expect(openedChats).toEqual([])
    await view.change(() => startOnWorker!.click())
    expect(openedChats).toEqual(['hobkin:a1b2c3d4'])
    const workspace = { name: 'project', source: 'project' as const, testing: false }
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, machine: target, workspace }]])
    expect(lastCompute({ home, project: cwd, form: 'chat' }, saved)).toEqual({ machine: target, subagents: null, workspace })
    const next = await mountView(() => createElement(NewHobkin))
    try {
      await next.change(() => checkbox(next.container, 'Use external compute').click())
      machine.revoked = true
      await next.change(() => checkbox(next.container, 'Use external compute').click())
      await next.change(() => checkbox(next.container, 'Use external compute').click())
      expect(rows(next.container, 'BUTTON').find(row => row.textContent === 'Start on studio')?.attributes.disabled).toBeDefined()
      await next.change(() => checkbox(next.container, 'Use external compute').click())
      await next.change(() => rows(next.container, 'BUTTON').find(row => row.textContent === 'Start on This Mac')!.click())
      expect(launches[1]).toEqual(['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' } }])
    } finally { await next.unmount() }
  } finally {
    machine.revoked = false
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'localStorage')
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('from Home a worker starts in an empty workspace, and builds and tests is one more choice of the same worker', async () => {
  launches.length = 0
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  try {
    await view.change(() => chooseFolder!('~'))
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    const worker = rows(view.container, 'SELECT')[0]!
    // From Home there is no project for subagents to get.
    expect(worker.options.some(option => option.textContent.includes('subagents'))).toBe(false)
    await view.change(() => worker.choose(worker.options.find(option => option.textContent === 'studio · builds and tests')!.attributes.value!))
    expect(view.container.textContent).toContain('an empty workspace')
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on studio')!.click())
    expect(launches).toEqual([['hobkin.start', { cwd: '~', engine: { kind: 'tier', tier: 'mid' }, machine: target,
      workspace: { name: 'workspace', source: 'empty', testing: true } }]])
  } finally {
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('subagents on a worker keep the conversation on This Mac in the chosen folder', async () => {
  launches.length = 0
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  try {
    await view.change(() => chooseFolder!(cwd))
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    const worker = rows(view.container, 'SELECT')[0]!
    await view.change(() => worker.choose(worker.options.find(option => option.textContent === 'This Mac · subagents on studio')!.attributes.value!))
    expect(launches).toEqual([])
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === 'Start on This Mac · authorize subagents on studio')!.click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, subagentMachine: target }]])
  } finally {
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'document')
  }
})

/** The sheet open on a project with these machines in the pool, and external compute on. */
async function openWithPool(machines: typeof pool.machines, run: (view: Awaited<ReturnType<typeof mountView>>, parts: {
  picker: () => Node; choose: (words: string) => Promise<void>; button: (words: string) => Node | undefined; offered: () => string[]
}) => Promise<void>) {
  pool.machines = machines
  launches.length = remembered.length = selectedEngines.length = 0
  const storage = new Map<string, string>()
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => { storage.set(key, value) } } })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const view = await mountView(() => createElement(NewHobkin))
  const picker = () => rows(view.container, 'SELECT')[0]!
  try {
    await view.change(() => chooseFolder!(cwd))
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    await run(view, {
      picker,
      choose: words => view.change(() => picker().choose(picker().options.find(option => option.textContent === words)!.attributes.value!)),
      button: words => rows(view.container, 'BUTTON').find(row => row.textContent === words),
      offered: () => picker().options.map(option => option.textContent),
    })
  } finally {
    pool.machines = [machine]
    await view.unmount()
    Reflect.deleteProperty(globalThis, 'localStorage')
    Reflect.deleteProperty(globalThis, 'document')
  }
}
const MAC_OPTION = 'macbook · Gemini 4 Neon High'
const MAC_START = 'Start Antigravity on macbook'

test('a native Mac is only ever an explicit choice, and starts on its own engine with no workspace from a Pi default', async () => {
  await openWithPool([mac], async (view, { picker, choose, button }) => {
    // Even alone in the pool it waits to be chosen.
    expect(picker().options.map(option => option.textContent)).toEqual(['Choose a worker', MAC_OPTION])
    expect(button('Choose a worker')?.attributes.disabled).toBeDefined()
    await choose(MAC_OPTION)
    expect(launches).toEqual([])
    // Before Start: the engine, what is sent, what may run there, and that nothing is applied here.
    for (const words of ['Gemini 4 Neon High', 'committed files of Project', 'your message', 'isolated folder', 'run commands and tests', 'review']) expect(view.container.textContent).toContain(words)
    expect(JSON.parse(rows(view.container, 'FORM')[0]!.attributes['data-launch-hints']!)).toEqual({ form: 'chat', engine: 'antigravity', tier: 'unknown', folder: 'project', machine: 'named', subagents: 'local', workspace: 'absent', source: 'project', admission: 'not observed' })
    await view.change(() => button(MAC_START)!.click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'antigravity', model: 'gemini-4-neon-high' }, machine: macTarget }]])
    // The local default stays Mid, and the Mac is not remembered as a destination.
    expect(selectedEngines).toEqual([])
    expect(remembered.map(args => args.slice(1))).toEqual([[cwd, { kind: 'tier', tier: 'mid' }, { kind: 'antigravity', model: 'gemini-4-neon-high' }]])
    expect(lastCompute({ home, project: cwd, form: 'chat' })).toEqual({ machine: null, subagents: null })
  })
})

test('a native Mac that stops matching disables Start instead of starting anywhere else, and another choice still works', async () => {
  await openWithPool([machine, mac], async (view, { choose, button, offered }) => {
    await choose(MAC_OPTION)
    const again = async (machines: typeof pool.machines) => { pool.machines = machines; await view.change(() => chooseFolder!('~')); await view.change(() => chooseFolder!(cwd)) }
    for (const change of [{ reachable: false }, { revoked: true }, { free: 0 }, { pairingId: 'd'.repeat(64) }, { capabilities: machine.capabilities }]) {
      await again([machine, { ...mac, ...change }])
      expect(button(MAC_START)?.attributes.disabled).toBeDefined()
      await view.change(() => button(MAC_START)!.click())
      expect(launches).toEqual([])
    }
    await again([machine])
    expect(offered()).toContain('macbook · Unavailable (choose again)')
    expect(button(MAC_START)?.attributes.disabled).toBeDefined()
    await choose('studio')
    await view.change(() => button('Start on studio')!.click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' }, machine: target, workspace: { name: 'project', source: 'project', testing: false } }]])
  })
})

test('from Home the user can pick a native Mac without sending a local project', async () => {
  await openWithPool([mac], async (view, { choose, button, offered }) => {
    await view.change(() => chooseFolder!('~'))
    expect(offered()).toContain(MAC_OPTION)
    await choose(MAC_OPTION)
    expect(view.container.textContent).toContain('~/Poetry')
    expect(view.container.textContent).toContain('No files from This Mac')
    expect(JSON.parse(rows(view.container, 'FORM')[0]!.attributes['data-launch-hints']!)).toMatchObject({
      folder: 'home', engine: 'antigravity', machine: 'named', workspace: 'absent', source: 'none',
    })
    await view.change(() => button(MAC_START)!.click())
    expect(launches).toEqual([['hobkin.start', { cwd: '~', engine: { kind: 'antigravity', model: 'gemini-4-neon-high' }, machine: macTarget }]])
  })
})

test('unchecking external compute after choosing a native Mac returns to the local choice', async () => {
  await openWithPool([mac], async (view, { choose, button }) => {
    await choose(MAC_OPTION)
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    // Checked again, it does not come back by itself.
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    expect(button('Choose a worker')?.attributes.disabled).toBeDefined()
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    await view.change(() => button('Start on This Mac')!.click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' } }]])
  })
})

test('a Pi worker that loses the chosen ability is shown as unavailable, not as another option', async () => {
  await openWithPool([machine], async (view, { choose, button, offered }) => {
    await choose('studio · builds and tests')
    pool.machines = [{ ...machine, capabilities: ['workspace-chat-v1'] }]
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent.startsWith('High'))!.click())
    expect(offered()).toEqual(['Choose a worker', 'studio · Unavailable (choose again)', 'studio'])
    expect(button('Start on studio')?.attributes.disabled).toBeDefined()
    await choose('studio')
    expect(button('Start on studio')?.attributes.disabled).toBeUndefined()
  })
})

test('changing from Home to a project starts Pi and Claude Code directly in the selected folder', async () => {
  const cases = [
    [{ kind: 'tier', tier: 'mid' }, 'Start on This Mac'],
    [{ kind: 'claude', model: 'sonnet', effort: 'high' }, 'Start Claude Code on This Mac'],
  ] as const
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  try {
    for (const [engine, label] of cases) {
      last.cwd = '~'
      last.engine = engine
      launches.length = 0
      const view = await mountView(() => createElement(NewHobkin))
      try {
        await view.change(() => chooseFolder!(cwd))
        expect(launches).toEqual([])
        await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === label)!.click())
        expect(launches).toEqual([['hobkin.start', { cwd, engine }]])
      } finally { await view.unmount() }
    }
  } finally {
    last.cwd = cwd
    last.engine = { kind: 'tier', tier: 'mid' }
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('every selected mode opens normal Home chat and unsupported remote modes refuse launch', async () => {
  Object.defineProperty(globalThis, 'document', { configurable: true, value: { activeElement: null } })
  const cases = [
    [{ kind: 'tier', tier: 'fast' }, { cwd: '~', engine: { kind: 'tier', tier: 'fast' } }, true, 'Start'],
    [{ kind: 'tier', tier: 'max' }, { cwd: '~', selectedTier: 'max', engine: { kind: 'claude', model: 'opus', effort: 'max' } }, false, 'Start Claude Code'],
    [{ kind: 'claude', model: 'sonnet', effort: 'high' }, { cwd: '~', engine: { kind: 'claude', model: 'sonnet', effort: 'high' } }, false, 'Start Claude Code'],
    [{ kind: 'pi', model: 'openai/gpt', effort: 'medium' }, { cwd: '~', selectedTier: null, engine: { kind: 'pi', model: 'openai/gpt', effort: 'medium' } }, true, 'Start'],
    [{ kind: 'autoresearch', tier: 'high' }, { cwd: '~', mode: 'autoresearch', discussGoal: true, engine: { kind: 'tier', tier: 'high' } }, false, 'Start Autoresearch'],
  ] as const
  try {
    for (const [choice, expected, remote, label] of cases) {
      last.cwd = '~'
      last.engine = choice.kind === 'autoresearch' ? { kind: 'tier', tier: choice.tier } : choice
      launches.length = 0
      openedChats.length = 0
      const view = await mountView(() => createElement(NewHobkin))
      try {
        if (choice.kind === 'autoresearch') {
          const mode = rows(view.container, 'BUTTON').find(row => row.textContent.startsWith('Autoresearch'))!
          await view.change(() => mode.click())
        }
        await view.change(() => checkbox(view.container, 'Use external compute').click())
        if (remote) {
          const picker = rows(view.container, 'SELECT').find(row => row.options.some(option => option.textContent.includes('studio')))!
          await view.change(() => picker.choose(picker.options.find(option => option.textContent.includes('studio'))!.attributes.value!))
        }
        const external = rows(view.container, 'BUTTON').find(row => row.textContent.includes(remote ? label + ' on studio' : 'Choose a worker'))!
        expect(external.attributes.disabled !== undefined).toBe(!remote)
        expect(launches).toEqual([])
        await view.change(() => checkbox(view.container, 'Use external compute').click())
        await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === label + ' on This Mac')!.click())
        expect(launches).toEqual([['hobkin.start', expected]])
        expect(openedChats).toEqual(['hobkin:a1b2c3d4'])
      } finally { await view.unmount() }
    }
  } finally {
    last.engine = { kind: 'tier', tier: 'mid' }
    Reflect.deleteProperty(globalThis, 'document')
  }
})

test('Tab on Start cycles across tiers, Claude Code, Antigravity, Custom, and Autoresearch without losing focus', async () => {
  last.engine = { kind: 'tier', tier: 'mid' }
  antigravityStore.state = { status: { installed: true, models: [] }, settings: {} }
  const view = await mountView(() => createElement(NewHobkin), true)
  const form = () => rows(view.container, 'FORM')[0]!
  const startButton = () => rows(view.container, 'BUTTON').at(-1)!
  const activeEngine = () => JSON.parse(form().attributes['data-launch-hints']!) as { engine: string; tier: string }
  try {
    expect<unknown>(document.activeElement).toBe(startButton())
    const seen: string[] = [`${activeEngine().engine}:${activeEngine().tier}`]
    for (let i = 0; i < 8; i++) {
      await view.change(() => (document.activeElement as unknown as Node).press('Tab'))
      const hint = activeEngine()
      seen.push(`${hint.engine}:${hint.tier}`)
    }
    expect(seen).toEqual([
      'tier:mid',
      'tier:high',
      'tier:max',
      'claude:unknown',
      'antigravity:unknown',
      'pi:unknown',
      'autoresearch:mid',
      'tier:fast',
      'tier:mid',
    ])

    // When external compute disables Start on a local-only app, focus moves to the form so Tab keeps cycling.
    await view.change(() => checkbox(view.container, 'Use external compute').click())
    await view.change(() => startButton().focus())
    await view.change(() => startButton().press('Tab')) // high
    await view.change(() => startButton().press('Tab')) // max (routed to Claude -> disables Start)
    expect(startButton().disabled).toBe(true)
    expect<unknown>(document.activeElement).toBe(form())
    await view.change(() => form().press('Tab')) // claude (still disabled)
    await view.change(() => form().press('Tab')) // antigravity (still disabled)
    await view.change(() => form().press('Tab')) // pi (re-enables Start)
    expect(activeEngine().engine).toBe('pi')
    expect(startButton().disabled).toBe(false)
    expect<unknown>(document.activeElement).toBe(startButton())
  } finally {
    antigravityStore.state = null
    last.engine = { kind: 'tier', tier: 'mid' }
    await view.unmount()
  }
})

test('Ludicrous planning stays local and Go alone authorizes packet workers for the displayed run', async () => {
  launches.length = 0
  const projects = [{ slug: 'project', name: 'Project', state: 'chosen', kind: 'code' } as WorkProject]
  const start = { slug: 'project', idea: 'A project', folder: { clean: true, reason: null } }
  let phase: LudicrousState = { machine: SAMPLE_LUDICROUS.machine, run: null }
  pool.machines = [machine, mac]
  let redraw: (() => void) | undefined
  const view = await mountView(() => {
    const [, update] = useReducer(n => n + 1, 0)
    redraw = update
    return createElement(LudicrousPage, { state: phase, projects, live: true, start })
  })
  try {
    const picker = rows(view.container, 'SELECT').find(row => row.options.some(option => option.textContent.includes('studio')))!
    expect(picker).toBeDefined()
    // A native Mac runs one chat, never packets, so it is not listed as a worker that needs an update.
    expect(picker.options.some(option => option.textContent.includes('macbook'))).toBe(false)
    await view.change(() => picker.choose(picker.options.find(option => option.textContent.includes('studio'))!.attributes.value!))
    const withHint = (node:Node): Node | undefined => node.attributes['data-launch-hints'] ? node : node.childNodes.map(withHint).find(Boolean)
    const ludicrousRoot = withHint(view.container)!
    expect(JSON.parse(ludicrousRoot.attributes['data-launch-hints']!)).toEqual({form:'ludicrous',engine:'ludicrous',tier:50,folder:'project',machine:'named',subagents:'unknown',workspace:'unknown',source:'project',admission:'not observed'})
    expect(launches).toEqual([])
    await view.change(() => rows(view.container, 'BUTTON').find(row => row.textContent === "Let's plan this on This Mac")!.click())
    expect(launches).toEqual([['work.ludicrous.plan', { slug: 'project', idea: 'A project', tier: 50 }]])
    phase = { ...phase, run: { ...SAMPLE_LUDICROUS.run!, id: 'run-1', slug: 'project', phase: 'plan-ready', areas: [], history: [] } }
    await view.change(() => redraw!())
    const approve = rows(view.container, 'BUTTON').find(row => row.textContent === 'Go Ludicrous · packet workers on studio')!
    expect(approve.attributes.disabled).toBeUndefined()
    await view.change(() => approve.click())
    expect(launches[1]).toEqual(['work.ludicrous.go', { answers: {}, runId: 'run-1', workerMachine: target }])
  } finally {
    pool.machines = [machine]
    await view.unmount()
  }
})
