import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createElement, type ButtonHTMLAttributes, type Ref } from 'react'
import type { SpecialistSettings } from '#shared/tiers/specialists.ts'
import type { ModelChoice } from '#shared/tiers/tiers.ts'
import type { EngineChoice } from '../src/features/hobkins/rules.ts'
import { sampleTiers } from '../src/features/tiers/sample.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

const cwd = '/project', home = '/test-home'
const target = { name: 'studio', workerId: '281062ff-8c17-4cb1-86b6-a0c778b403b1', pairedAt: '2026-12-03T00:00:00.000Z', pairingId: 'a'.repeat(64) }
const machine = { ...target, eligible: true, revoked: false, free: 1, slots: 1, occupied: 0, reachable: true, capabilities: ['durable-chat-v1', 'workspace-chat-v1', 'test-chat-v1', 'owned-subagent-v1'] }
const host = { home, epoch: 1, link: 'open', snapshotReady: true, models: { models: [] as unknown[] }, snapshot: { work: { projects: [{ name: 'Project', slug: 'project', path: cwd }] } } }
const launches: unknown[][] = []
const remembered: unknown[][] = []
const chosen: unknown[] = []
const astra: ModelChoice = { id: 'openai-codex/gpt-6.3-astra', name: 'GPT-6.3 Astra', provider: 'OpenAI', efforts: ['medium', 'high', 'max'] }
const models: ModelChoice[] = [astra]
const roles: SpecialistSettings['roles'] = [
  { id: 'lead', label: 'Team lead', models: [{ engine: 'pi', model: astra.id, effort: 'max' }] },
  { id: 'coding', label: 'Coding', models: [{ engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, { engine: 'pi', model: astra.id, effort: 'high' }] },
  { id: 'design', label: 'Design & UX', models: [{ engine: 'claude', model: 'opus', effort: 'high' }] },
  { id: 'debug', label: 'Debug & test', models: [{ engine: 'pi', model: astra.id, effort: 'high' }] },
  { id: 'games', label: 'Games', models: [{ engine: 'pi', model: astra.id, effort: 'medium' }] },
]
const tiers = { source: { identity: home + '\n1' } as { identity: string } | null, config: sampleTiers, follows: {}, checks: null, specialists: undefined as SpecialistSettings | undefined, receiveHostTiers() {}, openTiers() {} }
const claude = { state: { status: { installed: true }, settings: { tiers: {} } }, readProblem: null }
const antigravity = { state: { status: { installed: true, models: [{ id: 'gemini-4-neon', name: 'Gemini Neon', efforts: ['high', 'xhigh'] }] }, settings: { tiers: {} } }, readProblem: null }
const sheet = {
  open: true, prompt: null, routes: null, started: null, prepared: null as object | null,
  last: { cwd, engine: null as EngineChoice | null, pi: undefined as { model: string; effort: 'high' } | undefined },
  specialist: undefined as string | null | undefined,
  closeSheet() {}, cacheRoutes() {},
  remember(...args: unknown[]) { remembered.push(args) },
  selectEngine(engine: unknown) { chosen.push(engine) },
  selectSpecialist(id: string | null) { chosen.push(id) },
}
const selectStore = <S>(state: S) => Object.assign((read: (state: S) => unknown) => read(state), { getState: () => state })
const button = ({ ref, children, onClick, disabled, 'aria-label': label }: ButtonHTMLAttributes<HTMLButtonElement> & { ref?: Ref<HTMLButtonElement> }) =>
  createElement('button', { ref, onClick, disabled, 'aria-label': label }, children)
const useHost = selectStore(host)
const runCommand = async (...args: unknown[]) => {
  launches.push(args)
  return { id: 'a1b2c3d4' }
}
readViews({
  '@base-ui/react/dialog': { Dialog: Object.fromEntries(['Root', 'Portal', 'Popup', 'Backdrop', 'Title', 'Description', 'Close'].map((key) => [key, passing])) },
  'motion/react': { motion: stillMotion, AnimatePresence: passing },
  'components/ui/select.tsx': { Select: passing, SelectContent: passing, SelectItem: passing, SelectValue: passing, SelectTrigger: (props: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', props) },
  'components/ui/button.tsx': { Button: button },
  'app/view-store.ts': { useView: selectStore({ openAgentCanvas() {} }) },
  'app/still.ts': { useStill: () => true, holdStill: (value: unknown) => value },
  'features/hobkins/intro.ts': { introSeen: () => true, markIntroSeen() {} },
  'features/hobkins/store.ts': { useNewHobkin: selectStore(sheet) },
  'features/settings/claude-code-store.ts': { readClaudeCode: async () => null, useClaudeCode: selectStore(claude) },
  'features/settings/antigravity-store.ts': { readAntigravity: async () => null, useAntigravity: selectStore(antigravity) },
  'features/tiers/store.ts': { useTiers: selectStore(tiers) },
  'features/tiers/models.ts': { useModelChoices: () => models },
  'lib/host/client.ts': { hostStore: { getState: () => host }, readTiers: async () => tiers, runCommand },
  'lib/host/hooks.ts': { useHost },
  'lib/host/pool.ts': { usePoolVisibility: (_project?: string, enabled = true) => (enabled ? { status: 'live', snapshot: { machines: [machine], jobs: [] } } : { status: 'unavailable', snapshot: null }) },
  'lib/host/index.ts': { useHost, runCommand },
})
const { NewHobkin } = await import('../src/features/hobkins/NewHobkin.tsx')

type View = Awaited<ReturnType<typeof mountView>>
type Node = View['container']
const rows = (node: Node, tag: string): Node[] => (node.tagName === tag ? [node] : node.childNodes.flatMap((child) => rows(child, tag)))

const frame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
beforeEach(() => {
  Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: (run: () => void) => { run(); return 0 } })
  tiers.specialists = { mode: 'specialists', balance: true, roles }
  models.splice(0, models.length, astra)
  claude.state.status.installed = true
  Object.assign(sheet, { specialist: undefined, prepared: null, last: { cwd, engine: null, pi: undefined } })
  for (const list of [launches, remembered, chosen]) list.length = 0
})
afterEach(() => {
  if (frame) Object.defineProperty(globalThis, 'requestAnimationFrame', frame)
  else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
})

async function open(run: (sheet: {
  view: View
  start: () => Node
  form: () => Node
  radio: (words: string) => Node
  selected: () => string[]
  press: (key: string, detail?: Partial<KeyboardEvent>) => Promise<void>
}) => Promise<void>) {
  const view = await mountView(() => createElement(NewHobkin), true)
  const radios = () => rows(view.container, 'BUTTON').filter((row) => row.attributes.role === 'radio')
  try {
    await run({
      view,
      start: () => rows(view.container, 'BUTTON').at(-1)!,
      form: () => rows(view.container, 'FORM')[0]!,
      radio: (words) => radios().find((row) => row.textContent.startsWith(words))!,
      selected: () => radios().filter((row) => row.attributes['aria-checked'] === 'true').map((row) => row.textContent),
      press: (key, detail) => view.change(() => (document.activeElement as unknown as Node).press(key, detail)),
    })
  } finally { await view.unmount() }
}

test('a fast Enter during a host change cannot launch a fallback tier or another home’s team', async () => {
  const before = tiers.specialists
  tiers.source = null
  try {
    for (const team of [undefined, before]) {
      tiers.specialists = team
      await open(async ({ view, form }) => {
        await view.change(() => form().press('Enter'))
        expect(launches).toEqual([])
      })
    }
  } finally { tiers.source = { identity: home + '\n1' } }
})

test('Command+N and Enter start one agent on the lead’s exact model, named for it', async () => {
  await open(async ({ view, start, form }) => {
    expect(view.container.textContent).toContain('Let Astra lead')
    expect(rows(view.container, 'BUTTON').some((row) => row.textContent.startsWith('Mid'))).toBe(false)
    expect<unknown>(document.activeElement).toBe(start())
    // The page's own Enter clicks the focused button. This page has none of that, so the press goes to the form.
    await view.change(() => form().press('Enter'))
    await view.change(() => form().press('Enter'))
    const engine = { kind: 'pi', model: astra.id, effort: 'max' }
    expect(launches).toEqual([['hobkin.start', { cwd, engine, selectedTier: null }]])
    expect(remembered).toEqual([[{ id: 'a1b2c3d4' }, cwd, engine, 'lead']])
  })
})

test('a clicked specialist starts on its own engine and is remembered by id, with the keyboard back on Start', async () => {
  const cases = [
    ['Coding', 'coding', { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' }, 'Start Antigravity on This Mac', {}],
    ['Design & UX', 'design', { kind: 'claude', model: 'opus', effort: 'high' }, 'Start Claude Code on This Mac', {}],
    ['Games', 'games', { kind: 'pi', model: astra.id, effort: 'medium' }, 'Start on This Mac', { selectedTier: null }],
  ] as const
  for (const [label, id, engine, words, extra] of cases) {
    launches.length = chosen.length = 0
    await open(async ({ view, start, radio }) => {
      await view.change(() => radio(label).click())
      expect(chosen).toEqual([id])
      expect<unknown>(document.activeElement).toBe(start())
      expect(start().textContent).toBe(words)
      await view.change(() => start().click())
      expect(launches).toEqual([['hobkin.start', { cwd, engine, ...extra }]])
    })
  }
})

test('Tab and Shift+Tab go through every specialist and the other modes from Start and wrap, and Up goes to Folder', async () => {
  await open(async ({ view, selected, press }) => {
    const order = ['Let Astra lead', 'Coding', 'Design & UX', 'Debug & test', 'Games', 'Claude Code', 'Antigravity', 'Custom', 'Autoresearch', 'Let Astra lead']
    for (const words of order.slice(1)) {
      await press('Tab')
      // Custom and Autoresearch have radios of their own below the group.
      expect(selected()[0]!.startsWith(words)).toBe(true)
    }
    await press('Tab', { shiftKey: true })
    expect(selected()[0]!.startsWith('Autoresearch')).toBe(true)
    await press('ArrowUp')
    expect((document.activeElement as unknown as Node).attributes['aria-label']).toBe('Folder')
    expect(launches).toEqual([])
    expect(view.container.textContent).toContain('Autoresearch')
  })
})

test('a lost preferred model cannot start and is not swapped for the next one, until something else is chosen', async () => {
  sheet.specialist = 'debug'
  tiers.specialists = { mode: 'specialists', balance: true, roles: roles.map((role) => role.id === 'debug'
    ? { ...role, models: [{ engine: 'pi', model: 'openai-codex/gpt-6-gone', effort: 'high' }, ...role.models] } : role) }
  await open(async ({ view, start, form, radio, press }) => {
    expect(start().disabled).toBe(true)
    expect(view.container.textContent).toContain('gpt-6-gone is no longer available.')
    expect<unknown>(document.activeElement).toBe(form())
    await press('Enter')
    expect(launches).toEqual([])
    await view.change(() => radio('Games').click())
    expect(start().disabled).toBe(false)
  })
})

test('a removed specialty leaves nothing selected and nothing to start', async () => {
  sheet.specialist = 'removed'
  await open(async ({ start, form, selected, press }) => {
    expect(selected()).toEqual([])
    expect(start().disabled).toBe(true)
    expect<unknown>(document.activeElement).toBe(form())
    await press('Tab')
    expect(selected()[0]).toStartWith('Let Astra lead')
    expect(start().disabled).toBe(false)
  })
})

test('Custom keeps its own model beside specialists, and is what opens next', async () => {
  sheet.last.pi = { model: astra.id, effort: 'high' }
  await open(async ({ view, start, radio }) => {
    await view.change(() => rows(view.container, 'BUTTON').find((row) => row.textContent.startsWith('Other modes'))!.click())
    await view.change(() => radio('Custom').click())
    const engine = { kind: 'pi', model: astra.id, effort: 'high' }
    expect(chosen).toEqual([engine, null])
    await view.change(() => start().click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine, selectedTier: null }]])
    expect(remembered).toEqual([[{ id: 'a1b2c3d4' }, cwd, engine, undefined]])
  })
})

test('external compute takes a Pi specialist and refuses one on Claude Code', async () => {
  await open(async ({ view, start, radio }) => {
    await view.change(() => rows(view.container, 'INPUT').find((row) => row.type === 'checkbox')!.click())
    expect(start().textContent).toBe('Start on studio')
    await view.change(() => radio('Design & UX').click())
    expect(start().disabled).toBe(true)
    await view.change(() => radio('Debug & test').click())
    await view.change(() => start().click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'pi', model: astra.id, effort: 'high' }, selectedTier: null, machine: target, workspace: { name: 'project', source: 'project', testing: false } }]])
  })
})

test('a prepared Autoresearch launch stays on its tier while agents are assigned by specialty', async () => {
  sheet.prepared = { cwd, home, epoch: 1, tier: 'high', goal: 'Make it faster', project: 'project', pin: 'b'.repeat(64) }
  await open(async ({ view, start, press }) => {
    await press('Tab')
    expect(chosen).toEqual([])
    await view.change(() => start().click())
    expect(launches).toEqual([['hobkin.start', { cwd, mode: 'autoresearch', engine: { kind: 'tier', tier: 'high' }, autoresearchProject: { project: 'project', pin: 'b'.repeat(64) } }]])
  })
})

test('with Tiers the sheet still offers the four tiers', async () => {
  tiers.specialists = { mode: 'tiers', balance: true, roles }
  sheet.specialist = 'coding'
  await open(async ({ view, start, selected }) => {
    expect(selected()[0]).toStartWith('Mid')
    expect(view.container.textContent).not.toContain('Let Astra lead')
    await view.change(() => start().click())
    expect(launches).toEqual([['hobkin.start', { cwd, engine: { kind: 'tier', tier: 'mid' } }]])
  })
})
