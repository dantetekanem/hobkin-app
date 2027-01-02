import assert from 'node:assert/strict'
import { after, test } from 'node:test'
import { create } from 'zustand'
import type { SpecialistSettings } from '#shared/tiers/specialists.ts'
import { DEFAULT_REVIEW_TIERS, type HostTiers, type ModelChoice, type TiersChange } from '#shared/tiers/tiers.ts'
import type { PickerOwner } from '../src/features/tiers/picker-window.ts'
import { mountView, passing, readViews } from './view-draws.ts'

const previous = Object.getOwnPropertyDescriptor(globalThis, 'window')
Object.defineProperty(globalThis, 'window', { configurable: true, value: { localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, getSelection: () => ({}) } })
const keys = new Set<(event: object) => void>()
const previousKeys = { add: globalThis.addEventListener, remove: globalThis.removeEventListener }
Object.assign(globalThis, {
  addEventListener: (type: string, run: (event: object) => void) => void (type === 'keydown' && keys.add(run)),
  removeEventListener: (_type: string, run: (event: object) => void) => void keys.delete(run),
  requestAnimationFrame: () => 0,
})
after(() => {
  Object.assign(globalThis, { addEventListener: previousKeys.add, removeEventListener: previousKeys.remove })
  if (previous) Object.defineProperty(globalThis, 'window', previous)
  else Reflect.deleteProperty(globalThis, 'window')
})
const commandEnter = () => {
  let handled = false
  const event = { key: 'Enter', metaKey: true, get defaultPrevented() { return handled }, preventDefault() { handled = true } }
  for (const run of [...keys]) run(event)
}

const choice = (id: string, provider: string, efforts: ModelChoice['efforts']): ModelChoice => ({ id, name: id.split('/')[1]!, provider, efforts })
const PI = [choice('openai/sol', 'OpenAI', ['low', 'medium', 'high']), choice('openai/luna', 'OpenAI', ['low']), ...Array.from({ length: 150 }, (_, at) => choice(`big/model-${at}`, 'Big', ['low', 'high']))]
const agyStatus = { installed: true, signedIn: true, models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['xhigh'], explicitEfforts: ['xhigh'] }, { id: 'gemini-pro-orchestrator', name: 'Orchestrator', efforts: [] }] }
const host = create(() => ({ home: '/test', epoch: 1, link: 'open', snapshotReady: true, models: {}, snapshot: { main: { model: 'openai/sol', effort: 'medium' } } }))
const applied: TiersChange[] = []
const selected: unknown[] = []
let owner: PickerOwner | undefined
const lead = { model: 'openai/sol', effort: 'medium' } as const
const tier = { ...lead, follows: null }
const answer = (): HostTiers => ({
  lead, tiers: { fast: tier, mid: tier, high: tier, max: tier }, review: DEFAULT_REVIEW_TIERS, models: { fast: [], mid: [], high: [], max: [] },
  slotCapabilities: { agy: { supported: true } }, specialistsSupported: true,
})
let kept: HostTiers = answer()

readViews({
  'motion/react': { motion: { div: 'div', section: 'section', span: 'span' }, AnimatePresence: passing, useIsPresent: () => true },
  '@base-ui/react/dialog': { Dialog: {
    Root: ({ open, children }: { open: boolean; children: React.ReactNode }) => (open ? children : null), Portal: passing, Backdrop: () => null, Title: passing, Description: passing,
    Popup: ({ children }: { children: React.ReactNode }) => <div data-ui-tiers-picker="">{children}</div>,
    Close: ({ children }: { children: React.ReactNode }) => <button type="button">{children}</button>,
  } },
  'components/ui/button.tsx': { Button: ({ variant: _variant, ...props }: React.ComponentProps<'button'> & { variant?: string }) => <button type="button" {...props} /> },
  'components/ui/switch.tsx': { Switch: ({ checked, onCheckedChange }: { checked: boolean; onCheckedChange: (on: boolean) => void }) => <button type="button" role="switch" aria-checked={checked} onClick={() => onCheckedChange(!checked)} /> },
  'components/ui/select.tsx': { Select: () => null, SelectContent: () => null, SelectItem: () => null, SelectTrigger: () => null, SelectValue: () => null },
  'avatar/Hob.tsx': { Hob: () => null },
  'app/running-agents.ts': { useRunningAgents: () => [] },
  'app/focus-home.ts': { focusHome() {} },
  'app/still.ts': { useStill: () => true },
  'app/Reveal.tsx': { Rise: passing },
  'features/work/parts.tsx': { Segmented: ({ options, value, onChoose }: { options: readonly { value: string; label: string }[]; value: string; onChoose: (value: string) => void }) => options.map((option) => <button key={option.value} type="button" data-mode={option.value} aria-checked={option.value === value} onClick={() => onChoose(option.value)} />) },
  'features/tiers/use-host-tiers.ts': { tierSource: () => 'here', useHostTiers() {} },
  'features/tiers/models.ts': { useModelChoices: () => PI },
  'features/tiers/picker-window.ts': { bindModelPicker: (_root: unknown, given: PickerOwner) => { owner = given; return () => {} } },
  'features/settings/claude-code-store.ts': { useReadClaudeCode: () => claude, applyClaudeTiers: async () => {} },
  'features/settings/antigravity-store.ts': { useReadAntigravity: () => agy, useAntigravity: (select: (store: object) => unknown) => select({ observedStatus: observed }), applyAntigravityTiers: async () => {} },
  'lib/host/index.ts': { useHost: host, useHasHost: () => true, selectMainModel: async (...args: unknown[]) => { selected.push(args); return { applied: true } } },
  'lib/host/client.ts': { applyTiers: async (change: TiersChange) => { applied.push(change); kept = { ...kept, ...(change.specialists ? { specialists: change.specialists } : {}) }; return kept } },
})
const claude = { status: { installed: true }, settings: { tiers: {} } }
const agy = { status: agyStatus, settings: { tiers: {} } }
const observed = { host: host.getState(), status: agyStatus }
const { useTiers } = await import('../src/features/tiers/store.ts')
const { TiersLightbox } = await import('../src/features/tiers/TiersLightbox.tsx')

async function open(tiers: HostTiers, focus?: 'specialists') {
  kept = tiers
  applied.length = selected.length = 0
  useTiers.getState().receiveHostTiers(tiers, 'here')
  useTiers.getState().openTiers(focus)
  const page = await mountView(() => <TiersLightbox />, true)
  const find = (selector: string) => page.container.querySelector(selector)
  const button = (words: string) => page.container.querySelectorAll('button').find((node) => node.textContent.startsWith(words))!
  const click = (node: { click(): void } | null | undefined) => page.change(() => { assert.ok(node); node.click() })
  const row = (id: string) => find(`[data-model="${id}"]`)!
  return {
    ...page, find, button, click, row,
    toggle: (id: string) => click(row(id).querySelector('button')),
    // React loaded with this page watches the focused input, and reads its value at the next key.
    write: (words: string) => page.change(() => { const input = find('input')!; input.focusIn(); input.value = words; input.press('Shift') }),
    async close() { await page.change(() => useTiers.getState().closeTiers()); await page.unmount() },
  }
}

test('the setup shortcut previews the live team, never saves on open or cancel and only applies the team', async () => {
  const preview = await open(answer(), 'specialists')
  try {
    assert.ok(preview.find('[data-specialist="lead"]'))
    assert.equal(preview.button('Apply').disabled, false)
    assert.equal(useTiers.getState().specialists, undefined)
    await preview.click(preview.find('[data-mode="tiers"]'))
    assert.equal(preview.button('Apply').disabled, true)
  } finally { await preview.close() }
  assert.equal(applied.length, 0)
  const page = await open(answer(), 'specialists')
  try {
    await page.click(page.button('Apply'))
    assert.equal(applied.length, 1)
    assert.deepEqual(Object.keys(applied[0]!), ['specialists'])
    assert.equal(applied[0]!.specialists?.mode, 'specialists')
    assert.equal(applied[0]!.specialists?.roles.length, 7)
    assert.deepEqual(applied[0]!.specialists?.roles[1]?.models[0], { engine: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' })
    assert.deepEqual(selected, [])
  } finally { await page.close() }
})

test('a setup draft belongs to the host that offered it, even after editing a role', async () => {
  const page = await open(answer(), 'specialists')
  try {
    await page.click(page.find('[role="switch"]'))
    await page.change(() => useTiers.setState({ source: null }))
    await page.change(commandEnter)
    assert.deepEqual(applied, [])
    assert.equal(useTiers.getState().open, false)
  } finally { await page.close() }
})

test('a setup shortcut cannot override saved tiers or show a team after an extension downgrade', async () => {
  for (const old of [{ ...answer(), specialistsSupported: false }, { ...answer(), specialists: { mode: 'tiers' as const, balance: false, roles: [] } }]) {
    const page = await open(old, 'specialists')
    try {
      assert.equal(page.find('[data-specialist="lead"]'), null)
      assert.ok(page.button('Apply').disabled)
    } finally { await page.close() }
  }
})

test('the tiers are as they were until the user switches, and while specialists show no model control can be read', async () => {
  const page = await open(answer())
  try {
    assert.ok(page.button('Apply').disabled)
    assert.equal(page.container.querySelectorAll('section').length, 11, 'the lead, four tiers, the other models of each and both review roles')
    const before = owner!.state()!
    assert.equal(before.target, null)

    await page.click(page.find('[data-mode="specialists"]'))
    assert.equal(owner!.state(), null, 'a hidden panel holds no authority')
    assert.deepEqual(page.container.querySelectorAll('[data-specialist]').map((card) => card.dataset.specialist), ['main chat', 'lead', 'coding', 'design', 'writing', 'debug', 'research', 'general'])

    await page.click(page.find('[data-mode="tiers"]'))
    const back = owner!.state()!
    assert.deepEqual([back.values, back.saved], [before.values, before.saved])
    assert.ok(back.revision > before.revision, 'an observation from before the switch is stale')
    assert.equal(page.container.querySelectorAll('section').length, 11)
    assert.ok(page.button('Apply').disabled, 'there and back is no change')
  } finally { await page.close() }
})

test('several models are picked from the whole catalog, each at its own effort, and Apply saves only the specialists', async () => {
  const page = await open(answer())
  try {
    await page.click(page.find('[data-mode="specialists"]'))
    await page.click(page.find('[data-specialist="coding"]'))
    assert.equal(page.container.querySelectorAll('[data-model]').length, PI.length + 4 + 2, 'every concrete model of Pi, Claude Code and Antigravity')
    assert.ok(page.row('antigravity/gemini-pro-orchestrator'))
    assert.equal(page.find('[data-model="claude-code/default"]'), null)
    assert.ok(page.button('Apply').disabled, 'the models under the list cannot be applied')

    await page.write('model-149')
    assert.equal(page.container.querySelectorAll('[data-model]').length, 1)
    await page.toggle('big/model-149')
    await page.write('')
    await page.toggle('claude-code/opus')
    await page.click(page.row('claude-code/opus').querySelector('[data-value="max"]'))
    await page.click(page.row('claude-code/opus').querySelector('[aria-label="Prefer opus"]'))
    await page.toggle('antigravity/gemini-4-neon')
    assert.equal(page.row('big/model-149').querySelector('[data-value="high"]')!.getAttribute('aria-checked'), 'true')

    await page.click(page.button('3 selected'))
    assert.deepEqual(page.container.querySelectorAll('[data-model]').map((row) => row.dataset.model), ['claude-code/opus', 'openai/sol', 'big/model-149'])
    await page.change(commandEnter)
    assert.equal(page.find('[data-model]'), null, 'Command+Enter is Done first')
    assert.deepEqual(applied, [])

    await page.change(commandEnter)
    assert.equal(applied.length, 1)
    assert.deepEqual(Object.keys(applied[0]!), ['specialists'])
    const sent = (applied as TiersChange[])[0]!.specialists!
    assert.equal(sent.mode, 'specialists')
    assert.deepEqual(sent.roles.find(({ id }) => id === 'coding')!.models, [
      { engine: 'claude', model: 'opus', effort: 'max' },
      { engine: 'pi', model: 'openai/sol', effort: 'high' },
      { engine: 'pi', model: 'big/model-149', effort: 'high' },
    ])
    assert.deepEqual(selected, [])
    assert.equal(useTiers.getState().open, false)
  } finally { await page.close() }
})

test('Cancel leaves the card as it was, and the last model cannot be taken off', async () => {
  const page = await open(answer())
  try {
    await page.click(page.find('[data-mode="specialists"]'))
    const words = page.find('[data-specialist="coding"]')!.textContent
    await page.click(page.find('[data-specialist="coding"]'))
    for (const id of ['antigravity/gemini-4-neon', 'openai/sol']) await page.toggle(id)
    assert.ok(page.button('Done').disabled)
    await page.change(commandEnter)
    assert.ok(page.find('[data-model]'), 'Done waits for a model')
    await page.click(page.container.querySelectorAll('button').filter((node) => node.textContent === 'Cancel').at(-1))
    assert.equal(page.find('[data-specialist="coding"]')!.textContent, words)
  } finally { await page.close() }
})

test('the main chat and the team lead take one model that Pi runs, and the main chat is saved as it always was', async () => {
  const page = await open(answer())
  try {
    await page.click(page.find('[data-mode="specialists"]'))
    await page.click(page.find('[data-specialist="lead"]'))
    assert.equal(page.container.querySelectorAll('[data-model]').length, PI.length)
    await page.click(page.container.querySelectorAll('button').filter((node) => node.textContent === 'Cancel').at(-1))
    await page.click(page.find('[data-mode="tiers"]'))
    await page.click(page.find('[data-mode="specialists"]'))
    await page.click(page.find('[data-specialist="main chat"]'))
    await page.toggle('openai/luna')
    assert.equal(page.container.querySelectorAll('[role="radio"]').filter((node) => node.parentElement!.dataset.model && node.getAttribute('aria-checked') === 'true').length, 1)
    await page.click(page.button('Done'))
    await page.click(page.find('[data-mode="tiers"]'))
    await page.click(page.button('Apply'))
    assert.deepEqual(selected, [['openai/luna', 'low']])
  } finally { await page.close() }
})

test('a specialty the user adds is kept only once it has a model, and can be taken away again', async () => {
  const saved: SpecialistSettings = { mode: 'specialists', balance: false, roles: [{ id: 'lead', label: 'Team lead', models: [{ engine: 'pi', ...lead }] }] }
  const page = await open({ ...answer(), specialists: saved })
  const add = async (name: string) => {
    await page.click(page.button('Add specialty'))
    await page.write(name)
    // The page of plain nodes sends no submit event, so the form's own handler is called.
    await page.change(() => {
      const form = page.find('form') as unknown as Record<string, { onSubmit: (event: object) => void }>
      form[Object.keys(form).find((key) => key.startsWith('__reactProps'))!]!.onSubmit({ preventDefault() {} })
    })
  }
  try {
    assert.equal(owner!.state(), null, 'saved specialists open on the specialists')
    await add('Team lead')
    assert.match(page.find('[role="alert"]')!.textContent, /already/)
    await page.click(page.button('Cancel'))
    await add('Maps')
    await page.toggle('openai/sol')
    await page.click(page.button('Done'))
    await page.click(page.find('[role="switch"]'))
    await page.click(page.button('Apply'))
    assert.deepEqual(applied, [{ specialists: { ...saved, balance: true, roles: [...saved.roles, { id: 'maps', label: 'Maps', models: [{ engine: 'pi', model: 'openai/sol', effort: 'high' }] }] } }])

    await page.change(() => useTiers.getState().openTiers())
    await page.click(page.find('[data-specialist="lead"]'))
    assert.equal(page.button('Remove specialty'), undefined, 'the team lead stays')
    await page.click(page.button('Cancel'))
    await page.click(page.find('[data-specialist="maps"]'))
    await page.click(page.button('Remove specialty'))
    assert.equal(page.find('[data-specialist="maps"]'), null)
  } finally { await page.close() }
})

test('the previous home’s specialty support cannot enable a new home', async () => {
  const page = await open(answer())
  try {
    await page.change(() => useTiers.getState().receiveHostTiers(answer(), 'elsewhere'))
    await page.click(page.find('[data-mode="specialists"]'))
    assert.equal(page.find('[data-specialist]'), null)
    assert.deepEqual(applied, [])
  } finally { await page.close() }
})

test('without a delegation package that knows specialists, the tiers stay and the window says why', async () => {
  const page = await open({ ...answer(), specialistsSupported: false })
  try {
    await page.click(page.find('[data-mode="specialists"]'))
    assert.equal(page.find('[data-specialist]'), null)
    assert.match(page.container.textContent, /Specialists need a newer pi-extended-teams/)
  } finally { await page.close() }
})
