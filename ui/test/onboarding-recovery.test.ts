import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, mock, test } from 'node:test'
import { createElement as h, useEffect, type ComponentProps } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'
import { sampleGoalCards } from '../src/features/onboarding/sample-cards.ts'
import { beatOf, type Answers, type BeatId, type Facts } from '../src/features/onboarding/story.ts'
import { cardPicksOf, cardsInOrder, keepCard, NO_PICKS } from '../src/features/onboarding/cards.ts'
import type { ModelsState } from '#shared/protocol/models.ts'
import type { Goal, PiSetup, SetupSaved } from '#shared/protocol/setup.ts'
import type { CardsScreen } from '../src/features/onboarding/CardsScreen.tsx'

// Real story, store, card rules and hand-off. Only the host, presentation and chat delivery are stand-ins.
const pi: PiSetup = { installed: true, version: '1.5.0', matches: true, pinned: '1.5.0', canInstall: false, installCommand: '', packages: [] }
const online: ModelsState = { providers: [{ name: 'A', id: 'a', connected: true }], models: [{ provider: 'a', id: 'test', name: 'Test', thinking: [], contextWindow: null }] }
const offline: ModelsState = { providers: [{ id: 'openai-codex', name: 'ChatGPT', connected: false, signIn: { label: 'ChatGPT', subscription: true } }], models: [] }
const home = { models: online, home: 'first', epoch: 1, messages: [], link: 'open', model: 'live', owner: { state: 'live' }, snapshot: { busy: false, schedules: [] }, signIn: { status: 'signed-in' } }
let saved: SetupSaved | null
let profile: Promise<unknown>
let reads: number, failPi: boolean, observed: PiSetup
let launch: () => Promise<PiSetup>
let commands: unknown[], uploads: unknown[]
let profileWrites: unknown[]
let firstModels: Promise<unknown>, saves: number
let follow: ((id: string, answer: { value: string }) => Promise<string | null>) | undefined
let question: { id: string; revision: string; from: string; question: string; choices: { value: string; label: string }[] } | null
let answered: unknown[]
let sends: string[]
let outcome: boolean | 'unknown'
let tours: number
let pick: (answers: string[]) => void, typed: (text: string) => Promise<string | null>
let cards: ComponentProps<typeof CardsScreen> | undefined
const send = async (text: string) => { sends.push(text); return outcome }
const storage = new Map<string, string>()
const globals = {
  location: { search: '' }, localStorage: { getItem: (key: string) => storage.get(key), setItem: (key: string, value: string) => storage.set(key, value) },
  addEventListener() {}, removeEventListener() {}, requestAnimationFrame: () => 1, cancelAnimationFrame() {}, innerWidth: 1200, innerHeight: 800,
}
const previous = Object.keys(globals).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)] as const)
Object.assign(globalThis, globals)
mock.timers.enable({ apis: ['setTimeout'] })
after(() => {
  mock.timers.reset()
  for (const [key, desc] of previous) {
    if (desc) Object.defineProperty(globalThis, key, desc)
    else Reflect.deleteProperty(globalThis, key)
  }
})

function reply(key: string, args: SetupSaved) {
  switch (key) {
    case 'setup.pi':
      reads++
      if (failPi) throw Error('Pi check unavailable')
      return observed
    case 'setup.launcher': commands.push(args); return launch()
    case 'setup.install-pi': commands.push(key); return observed
    case 'claude-code.read': return { status: {} }
    case 'setup.saved': return saved
    case 'setup.needs': return { needs: [] }
    case 'setup.watchers': return { goals: sampleGoalCards(args.goals) }
    case 'setup.save': saved = args; return args
    case 'setup.telemetry': uploads.push(args); return args
    case 'tiers.first': saves++; return firstModels
    case 'profile.set': profileWrites.push(args); return profile
    default: throw Error('Unexpected command ' + key)
  }
}
readViews({
  'app/keys.ts': { focusInput() {} }, 'app/setup-controls-window.ts': { bindSetupControls() {}, cleanSetupInput() {} },
  'app/still.ts': { useStill: () => true }, 'avatar/pets.ts': { isPet: () => false, PET_TOP: {}, PET_TOP_Y: 38, PET_FOOT_Y: 223 },
  'avatar/use-pet.ts': { usePet: () => 'none' }, 'components/ui/kbd.tsx': { Kbd: passing },
  'components/ui/button.tsx': { Button: ({ children, onClick, ref, disabled }: ComponentProps<'button'>) => h('button', { onClick, ref, disabled }, children) },
  'features/chat/chat-store.ts': { useChat: { getState: () => ({ send, sendPlain: send }) } },
  'features/settings/store.ts': { useSettings: Object.assign(() => 'still', { getState: () => ({ setSound() {}, setUsageEvents() {} }) }) },
  'features/sound/index.ts': { play() {}, wakeStory() {} }, 'features/tour/store.ts': { useTour: { getState: () => ({ startWith: () => ++tours }) } },
  'lib/host/index.ts': {
    answerQuestion(...args: unknown[]) { answered = args }, hostStore: { getState: () => home }, isLive: () => home.owner.state === 'live', runCommand: async (key: string, args: SetupSaved) => reply(key, args),
    useHasHost: () => true, useHost: (read: (state: typeof home) => unknown) => read(home),
    useModels: () => ({ ...home.models, ready: home.models.models.length > 0 }), usePendingQuestion: () => question,
  },
  'lib/motion.ts': { spring: {}, tween: {}, ease: {} }, 'lib/utils.ts': { cn: () => '' },
  'features/routines/host-data.ts': { routinesFromHost: () => ({ routines: [] }) },
  'features/onboarding/Actor.tsx': { Actor: ({ onArrived }: { onArrived: () => void }) => { useEffect(onArrived, []); return null } },
  'features/onboarding/AnswerField.tsx': { AnswerField: ({ onAnswer }: { onAnswer: typeof typed }) => { typed = onAnswer; return null } },
  'features/onboarding/Bubble.tsx': { Bubble: () => null, saidAfter: () => 0 },
  'features/onboarding/CardsScreen.tsx': { CardsScreen: (props: ComponentProps<typeof CardsScreen>) => { cards = props; return null } },
  'features/signin/ConnectModels.tsx': { ConnectModels: () => null, SigningIn: () => null },
  'features/onboarding/FollowUps.tsx': { FollowUps: ({ onAnswer }: { onAnswer: typeof follow }) => { follow = onAnswer; return null } },
  'features/onboarding/PickCloud.tsx': { PickCloud: ({ onAnswer }: { onAnswer: typeof pick }) => { pick = onAnswer; return null } },
  'features/onboarding/use-proof-tools.ts': { useProofTools: () => null },
  'features/onboarding/World.tsx': { World: passing, WORLD_TIMES: {} },
  'motion/react': {
    motion: { div: passing, section: passing, span: passing, button: 'button' }, MotionConfig: passing, AnimatePresence: passing,
    useMotionValue: () => ({ set() {} }), useSpring: () => null, useTransform: () => '',
  },
})
const { useSetup } = await import('../src/features/onboarding/store.ts')
const { Storyteller } = await import('../src/features/onboarding/Storyteller.tsx')
const { useFirstVisit } = await import('../src/features/onboarding/welcome.ts')
const state = useSetup.getState
const facts = (): Facts => ({ pi: state().pi, connected: ['A'], host: true, smart: true, asked: null, claude: false })
let view: Awaited<ReturnType<typeof mountView>>
beforeEach(() => {
  saved = null
  home.home = 'first'
  profile = Promise.resolve({})
  failPi = false
  observed = pi
  home.models = online
  home.owner.state = 'live'
  commands = []
  uploads = []
  profileWrites = []
  launch = async () => { throw Error('No supported Pi version found.') }
  reads = 0
  saves = 0
  firstModels = Promise.resolve({ set: false })
  follow = undefined
  answered = []
  question = null
  outcome = true
  sends = []
  tours = 0
  cards = undefined
  storage.clear()
  useFirstVisit.setState(null, true)
  useSetup.setState({ pi: null })
})
afterEach(async () => { await view?.unmount() })

async function start(at: BeatId = 'goals', trail: BeatId[] = [], answers: Answers = { replies: {}, computer: 'personal' }) {
  state().openSetup()
  useSetup.setState({ tale: { at, line: beatOf(at, answers, facts()).lines.length - 1, trail, ended: null }, answers })
  view = await mountView(() => h(Storyteller), true)
  // FirstRunSetup portals the story into the body, outside the inert app frame.
  view.body.appendChild(view.container)
  document.querySelector = () => null
}
const go = () => view.change(() => view.container.querySelector('[data-setup-step]')!.click())
const back = () => view.change(() => state().tell('back', facts()))
const at = () => state().tale.at
function choose(value: string) {
  const button = view.container.querySelector(`[data-setup-choice="${value}"]`)
  assert.ok(button, `Missing ${value} at ${at()}`)
  button.click()
  mock.timers.tick(1)
}

async function arrows(left: string, right: string) {
  const step = at()
  const dialog = view.container.querySelector('[data-setup-step]')!
  const buttons = dialog.querySelectorAll('button')
  for (const [key, expected] of [['ArrowLeft', left], ['ArrowRight', right], ['ArrowLeft', left]] as const) {
    const focused = [dialog, ...buttons].find(node => Object.is(node, document.activeElement))
    assert.ok(focused, `the new question needs the keyboard at ${step}`)
    await view.change(() => focused.press(key))
    assert.equal(at(), step, `${key} must not navigate away from ${step}`)
    assert.equal(buttons.find(button => Object.is(button, document.activeElement))?.textContent, expected, `${step} ${key}`)
  }
}

test('the two choices after sound reach the Pi command and installer without activating either', async () => {
  observed = { ...pi, source: 'missing', installed: false, matches: false, version: null, canInstall: true, bunVersion: '1.4.5' }
  home.models = offline
  await start('sound', [], { replies: {} })
  await arrows('With sound', 'Quiet')
  await view.change(() => choose('sound-off'))
  assert.equal(at(), 'pi')
  await arrows('Use a company command', 'Install Pi for Hobkin')
  assert.deepEqual(commands, [])
  assert.equal(reads, 1)
})

test('the optional packages offer lets the keyboard choose Not now or Install', async () => {
  observed = { ...pi, packages: [{ name: 'tools', installed: false, adds: 'Tools' }] }
  await start('subscription')
  await go() // The first line explains which packages are missing. The second offers them.
  await arrows('Not now', 'Install')
  assert.equal(state().answers.pi, undefined)
})

test('the package choice stays keyboard accessible as soon as a private install changes the panel', async () => {
  observed = { ...pi, source: 'missing', installed: false, matches: false, version: null, canInstall: true, bunVersion: '1.4.5' }
  await start('subscription')
  const install = view.container.querySelectorAll('button').find(button => button.textContent === 'Install Pi for Hobkin')
  assert.ok(install)
  observed = { ...pi, source: 'private', packages: [{ name: 'tools', installed: false, adds: 'Tools' }] }
  await view.change(() => install.click())
  await arrows('Not now', 'Install')
  assert.deepEqual(commands, ['setup.install-pi'])
})

test('the next pair takes focus, including telemetry, without carrying over an answer', async () => {
  await start('computer', ['goals-said'], { replies: {}, goals: ['life'] })
  await arrows('My own', 'From work')
  await view.change(() => choose('personal'))
  await arrows('Set them up', 'Take me in')
  await view.change(() => choose('no'))
  await arrows('Don’t share', 'Share telemetry')
  assert.equal(state().answers.usage, undefined)
  assert.deepEqual(uploads, [])
  await view.change(() => choose('no'))
  assert.deepEqual(uploads, [{ upload: false }])
  await arrows('Look again', 'Go on')
})

test('a two-button account panel responds to arrows without launching either option', async () => {
  home.models = { providers: [], models: [] }
  await start('subscription')
  assert.equal(at(), 'connect')
  await arrows('Use a company command', 'Check again')
  assert.deepEqual(commands, [])
})

function activeControl() {
  const dialog = view.container.querySelector('[data-setup-step]')!
  const active = [dialog, ...dialog.querySelectorAll('button'), view.body].find(node => Object.is(node, document.activeElement))
  assert.ok(active, `No keyboard owner at ${at()}`)
  return active
}

async function press(key: string, detail: Partial<KeyboardEvent> = {}) {
  await view.change(() => activeControl().press(key, detail))
}

function reached() {
  return view.container.querySelectorAll('[data-setup-reached]').map(node => node.textContent)
}

test('arrows and Enter work from sound through the Mac and routine questions in one setup', async () => {
  await start('sound', [], { replies: {} })
  await press('ArrowRight')
  assert.deepEqual(reached(), ['Quiet'])
  await press('Enter')
  await view.change(() => { mock.timers.tick(1) })
  assert.equal(state().answers.sound, false)
  assert.equal(at(), 'found')
  view.body.focus()
  await press('Enter')
  assert.equal(at(), 'name')
  await view.change(async () => { assert.equal(await typed('Test'), null) })
  await press('Enter')
  assert.equal(at(), 'email')
  await view.change(async () => { assert.equal(await typed(''), null) })
  assert.equal(at(), 'goals')
  await view.change(() => pick(['Keeping life in order']))
  await press('Enter')
  assert.equal(at(), 'computer')
  // WebKit can put the next key on the page, not on the dialog, when a form disappears.
  view.body.focus()
  await press('ArrowRight')
  assert.equal(activeControl().textContent, 'From work')
  assert.deepEqual(reached(), ['From work'])
  await press('ArrowLeft')
  assert.deepEqual(reached(), ['My own'])
  assert.equal(state().answers.computer, undefined)
  await press('Enter')
  await view.change(() => { mock.timers.tick(1) })
  assert.equal(state().answers.computer, 'personal')
  assert.equal(at(), 'more')
  assert.deepEqual(reached(), [])
  await press('ArrowLeft')
  assert.deepEqual(reached(), ['Set them up'])
  await press('ArrowRight')
  assert.deepEqual(reached(), ['Take me in'])
  assert.equal(state().answers.more, undefined)
  await press('Enter')
  await view.change(() => { mock.timers.tick(1) })
  assert.equal(at(), 'usage')
  assert.deepEqual(reached(), [])
  await press('Enter')
  await view.change(() => { mock.timers.tick(1) })
  assert.deepEqual(uploads, [], 'the last highlight is not consent to the next question')
})

test('a choice stays visible and Enter works even if the Mac declines button focus', async () => {
  await start('computer', ['goals-said'], { replies: {}, goals: ['life'] })
  for (const item of view.container.querySelectorAll('[data-setup-choice]')) item.focus = () => {}
  await press('ArrowRight')
  assert.deepEqual(reached(), ['From work'])
  await press('ArrowLeft', { shiftKey: true })
  await press('ArrowLeft', { isComposing: true })
  assert.deepEqual(reached(), ['From work'])
  assert.deepEqual(profileWrites, [])
  await press('Enter', { repeat: true })
  await view.change(() => { mock.timers.tick(1) })
  assert.deepEqual(profileWrites, [], 'a held Enter is not a confirmation')
  await press('Enter')
  await view.change(() => { mock.timers.tick(1) })
  assert.deepEqual(profileWrites, [{ computer: 'work' }])
  assert.equal(at(), 'computer-work')
  await press('Enter')
  assert.equal(at(), 'more')
  assert.deepEqual(reached(), [])
})

test('a covering dialog and its text field keep the arrows and Enter', async () => {
  await start('computer', [], { replies: {} })
  const overlay = view.body.appendChild(view.createElement('div'))
  overlay.setAttribute('role', 'dialog')
  const field = overlay.appendChild(view.createElement('input'))
  field.focus()
  await view.change(() => field.press('ArrowLeft'))
  await view.change(() => field.press('Enter'))
  view.body.focus()
  await press('ArrowRight')
  assert.deepEqual(reached(), [])
  assert.deepEqual(profileWrites, [])
  view.body.removeChild(overlay)
  await press('ArrowLeft')
  assert.deepEqual(reached(), ['My own'])
})

test('when focus falls to the page the visible highlight can still be confirmed, but Tab releases it', async () => {
  await start('computer', [], { replies: {}, goals: ['life'] })
  await press('ArrowLeft')
  await view.change(() => activeControl().focusOut(null))
  view.body.focus()
  assert.deepEqual(reached(), ['My own'])
  await press('Enter')
  await view.change(() => { mock.timers.tick(1) })
  assert.equal(at(), 'more')
  await press('ArrowRight')
  const skip = view.container.querySelectorAll('button').find(button => button.textContent === 'Skip setup')!
  await view.change(() => { activeControl().focusOut(skip); skip.focusIn() })
  assert.deepEqual(reached(), [])
  assert.equal(state().answers.more, undefined)
})

test('the physical Mac arrows still choose after text input when key is not an arrow name', async () => {
  await start('more', [], { replies: {}, goals: ['life'], computer: 'personal' })
  await press('\uF703', { code: 'ArrowRight' })
  assert.equal(activeControl().textContent, 'Take me in')
  await press('Unidentified', { code: 'ArrowLeft' })
  assert.equal(activeControl().textContent, 'Set them up')
  assert.equal(state().answers.more, undefined)
})

async function reach(step: BeatId) {
  for (let i = 0; i < 16 && at() !== step; i++) await go()
  assert.equal(at(), step)
}
async function goal(label: string, more: boolean) {
  await view.change(() => pick([label]))
  await reach('more')
  await go()
  await go()
  await view.change(() => choose(more ? 'yes' : 'no'))
}
async function keepOne() {
  await goal('Keeping life in order', true)
  await go()
  assert.ok(cards)
  const id = cards.group.starters[0]!.id
  await view.change(() => cards!.onPicks(keepCard(NO_PICKS, id).picks))
}
async function finish() {
  await reach('usage')
  const last = beatOf('usage', state().answers, facts()).lines.length - 1
  for (let line = state().tale.line; line < last; line++) await go()
  await view.change(() => choose('no'))
  await view.change(() => view.container.querySelectorAll('button').find(button => button.textContent === 'Go on')!.click())
  await reach('tour')
  await go()
  await view.change(() => { mock.timers.tick(300) })
  assert.equal(state().open, false)
}
function previousCards(goals: Goal[], count: number) {
  const groups = sampleGoalCards(goals)
  const picks = cardsInOrder(groups).slice(0, count).reduce((p, c) => keepCard(p, c.id).picks, NO_PICKS)
  return { goals, cards: cardPicksOf(groups, picks), answers: [], projects: [], computer: null, savedAt: '2026-01-01T00:00:00Z' }
}

test('login does not block onboarding while first models are still being verified', async () => {
  const pending = Promise.withResolvers<unknown>()
  firstModels = pending.promise
  await start('connected')
  assert.equal(state().choosingModels, true)
  await go()
  assert.equal(at(), 'name')
  await view.change(() => pending.resolve({ set: true, applied: true }))
  assert.equal(state().choosingModels, false)
  assert.equal(at(), 'name')
  assert.equal(saves, 1)
  assert.deepEqual(sends, [])
})

test('a real model verification failure follows a fast user to the next question without interrupting it', async () => {
  const pending = Promise.withResolvers<unknown>()
  firstModels = pending.promise
  await start('connected')
  await go()
  await view.change(() => pending.resolve({ set: true, applied: false }))
  assert.equal(at(), 'name')
  assert.match(view.container.querySelector('[role="status"]')?.textContent ?? '', /model/i)
  assert.equal(saves, 1)
})

test('a late model response never warns a different home', async () => {
  const pending = Promise.withResolvers<unknown>()
  firstModels = pending.promise
  await start('connected')
  home.home = 'replacement'
  await view.change(() => pending.reject(Error('old session')))
  assert.equal(view.container.querySelector('[role="status"]'), null)
  assert.equal(state().choosingModels, false)
})

test('a new installation hands the user straight to chat without sending a setup request', async () => {
  await start('usage')
  await view.change(() => useSetup.setState({ origin: 'first-run' }))
  await finish()
  assert.equal(useFirstVisit.getState()?.home, home.home)
  assert.equal(tours, 0)
  assert.deepEqual(sends, [])
})

test('skipping before the account step on a new Mac still saves once without opening a chat or starting the tour', async () => {
  const choice = Promise.withResolvers<unknown>()
  firstModels = choice.promise
  await start('hello')
  await view.change(() => useSetup.setState({ origin: 'first-run' }))
  await view.change(() => state().tell('skip', facts()))
  await view.change(() => { mock.timers.tick(300) })
  assert.equal(state().open, false)
  assert.equal(state().choosingModels, true)
  await view.change(() => choice.resolve({ set: false }))
  assert.equal(state().choosingModels, false)
  assert.equal(saves, 1)
  assert.equal(useFirstVisit.getState()?.home, home.home)
  assert.equal(tours, 0)
  assert.deepEqual(sends, [])
})

test('another home cannot inherit the welcome during the handoff animation', async () => {
  await start('tour')
  await view.change(() => useSetup.setState({ origin: 'first-run' }))
  await go()
  home.home = 'second'
  await view.change(() => { mock.timers.tick(300) })
  assert.equal(useFirstVisit.getState(), null)
  assert.equal(tours, 0)
  assert.deepEqual(sends, [])
})

test('failed Pi discovery holds a hosted setup and a retry checks Pi once before continuing', async () => {
  failPi = true
  await start('subscription')
  assert.equal(at(), 'subscription')
  failPi = false
  await go()
  assert.equal(reads, 2)
  assert.ok(state().pi?.matches)
  assert.equal(at(), 'found')
})

const commandButton = () => view.container.querySelectorAll('button').find(button => /company command/i.test(button.textContent))

test('a signed-out Mac gets all account choices before the owner starts, without a computer question', async () => {
  home.models = offline
  home.owner.state = 'idle'
  await start('sound', [], { replies: {} })
  await view.change(() => choose('sound-off'))
  assert.equal(at(), 'connect')
  assert.equal(reads, 1)
  assert.match(view.container.textContent, /ChatGPT/)
  assert.match(view.container.textContent, /Use an API key/)
  assert.ok(commandButton())
  assert.deepEqual(profileWrites, [])
  await view.change(() => commandButton()!.click())
  assert.equal(at(), 'launcher')
  await view.change(() => typed('   '))
  assert.equal(at(), 'connect')
  await view.change(() => commandButton()!.click())
  await back()
  assert.equal(at(), 'connect')
  assert.deepEqual(commands, [])
  assert.equal(reads, 1)
  assert.equal(saves, 0)
})

test('a resumed work Mac can repair a broken command, retry a refusal and proceed only with verified Pi and models', async () => {
  observed = { ...pi, launcher: 'old-pi', installed: false, version: null, matches: false, bunVersion: '1.4.5' }
  home.models = offline
  await start('subscription', [], { replies: {}, computer: 'work' })
  assert.equal(at(), 'pi')
  assert.ok(commandButton())
  await view.change(() => commandButton()!.click())
  assert.equal(at(), 'launcher')
  await view.change(async () => { assert.match(await typed('bad-pi') ?? '', /supported Pi/) })
  assert.equal(at(), 'launcher')
  assert.equal(state().pi?.launcher, 'old-pi')
  assert.equal(saves, 0)
  launch = async () => {
    home.models = { ...online, providers: [{ name: 'team-pi', id: 'launcher', connected: true, connectedBy: 'launcher' }] }
    return { ...pi, launcher: 'team-pi' }
  }
  await view.change(() => typed(' team-pi '))
  assert.equal(at(), 'connected')
  assert.equal(state().pi?.launcher, 'team-pi')
  assert.deepEqual(commands, [{ command: 'bad-pi', replace: 'old-pi' }, { command: 'team-pi', replace: 'old-pi' }])
  assert.deepEqual(profileWrites, [])
  await back()
  assert.equal(at(), 'connected')
  assert.equal(saves, 1)
})

test('saving a company command does not invent a connection if the catalog is still empty', async () => {
  home.models = offline
  await start('subscription')
  assert.equal(at(), 'connect')
  launch = async () => ({ ...pi, launcher: 'team-pi' })
  await view.change(() => commandButton()!.click())
  await view.change(() => typed('team-pi'))
  assert.deepEqual(commands, [{ command: 'team-pi' }])
  assert.equal(at(), 'connect')
  assert.equal(saves, 0)
  assert.ok(commandButton(), 'a configured command can still be corrected')
})

test('only a later privacy-sensitive goal asks whose Mac it is and saves that answer', async () => {
  await start('subscription', [], { replies: {} })
  assert.equal(at(), 'found')
  await reach('name')
  await view.change(() => typed('Ada'))
  await reach('email')
  await view.change(() => typed(''))
  await view.change(() => pick(['Keeping life in order']))
  await reach('computer')
  assert.deepEqual(profileWrites, [{ name: 'Ada' }])
  await view.change(() => choose('work'))
  assert.equal(at(), 'computer-work')
  assert.deepEqual(profileWrites, [{ name: 'Ada' }, { computer: 'work' }])
  assert.deepEqual(commands, [])
})

test('a new visit cannot use old Pi readiness, mark setup seen or start a tour after a failed read', async () => {
  await start('name')
  assert.equal(state().pi?.matches, true)
  await view.unmount()
  failPi = true
  await start('tour')
  await go()
  await view.change(() => { mock.timers.tick(300) })
  assert.equal(storage.get('hobkin-client-setup'), 'unfinished:personal')
  assert.equal(tours, 0)
})

for (const reopen of [false, true]) {
  test('late profile response after ' + (reopen ? 'reopening' : 'Back') + ' cannot update the story', async () => {
    const response = Promise.withResolvers<unknown>()
    profile = response.promise
    await start('name', ['found'])
    let submitted: Promise<string | null> | undefined
    await view.change(() => { submitted = typed('Old name') })
    if (reopen) {
      await view.change(() => state().tell('skip', facts()))
      await view.change(() => { mock.timers.tick(300) })
      await view.unmount()
      await start('hello')
    } else await back()
    const before = state().tale
    await view.change(async () => { response.resolve({}); await submitted })
    assert.equal(state().tale, before)
    assert.equal(state().answers.name, undefined)
  })
}

test('a late setup answer carries the revision of the question the user saw', async () => {
  question = { id: 'same', revision: 'original', from: 'hobkin', question: 'Daily?', choices: [{ value: 'yes', label: 'Yes' }] }
  await start()
  await keepOne()
  await view.change(() => cards!.onDone())
  await go()
  assert.ok(follow)
  const oldAnswer = follow
  question = { ...question, revision: 'replacement', question: 'Weekly?' }
  await view.change(() => state().note({}))
  await view.change(async () => { await oldAnswer('same', { value: 'yes' }) })
  assert.deepEqual(answered, ['same', { value: 'yes' }, 'original'])
})

test('Take me in never submits preselected routines from a previous setup', async () => {
  saved = previousCards(['job'], 1)
  await start()
  await goal('Finding a job', false)
  await finish()
  assert.equal(cards, undefined)
  assert.equal(tours, 1)
  assert.deepEqual(sends, [])
})

test('removing the last goal clears its picks before both saving and handing off', async () => {
  await start()
  await keepOne()
  for (let i = 0; i < 10 && at() !== 'goals'; i++) await back()
  assert.equal(at(), 'goals')
  await view.change(() => pick([]))
  await finish()
  assert.deepEqual(saved?.cards, [])
  assert.deepEqual(sends, [])
})

test('unoffered cards from previous goals do not consume the five slots', async () => {
  saved = previousCards(['life', 'job'], 5)
  await start()
  await goal('Starting a business', true)
  await view.change(async () => { await typed('') })
  await go()
  assert.ok(cards)
  assert.deepEqual(cards.picks, NO_PICKS)
  assert.equal(keepCard(cards.picks, cards.group.starters[0]!.id).full, false)
})

test('a refusal cannot be retried into another home', async () => {
  outcome = false
  await start()
  await keepOne()
  await view.change(() => cards!.onDone())
  await go()
  home.home = 'second'
  await finish()
  assert.equal(sends.length, 1)
})

for (const result of [false, 'unknown', true] as const) {
  test('writing retries only a definite refusal: ' + result, async () => {
    outcome = result
    await start()
    await view.change(() => useSetup.setState({ origin: 'first-run' }))
    await keepOne()
    await view.change(() => cards!.onDone())
    await go()
    if (result === true) await view.change(() => state().tell('answered', facts()))
    await finish()
    assert.equal(sends.length, result === false ? 2 : 1)
    if (!result) assert.equal(sends[1], sends[0])
  })
}

for (const source of ['configured', 'path'] as const) {
  test(`a working ${source} Pi reuses the model catalog without offering personal sign-in`, async () => {
    observed = { ...pi, source, launcher: 'company-pi' }
    home.models = offline
    await start('subscription')
    assert.equal(at(), 'subscription', 'Pi and the model catalog can arrive separately')
    assert.doesNotMatch(view.container.textContent, /ChatGPT|API key/)
    await view.change(() => { home.models = online; state().note({}) })
    assert.equal(at(), 'found')
    assert.equal(saves, 1)
    assert.deepEqual(commands, [])
  })
}

test('a Mac without Pi can choose a company command instead of installing a private copy', async () => {
  observed = { ...pi, source: 'missing', installed: false, matches: false, version: null, bunVersion: '1.4.5', canInstall: true }
  home.models = offline
  await start('subscription', [], { replies: {} })
  assert.equal(at(), 'pi')
  assert.match(view.container.textContent, /Install Pi for Hobkin/)
  assert.ok(commandButton())
  assert.doesNotMatch(view.container.textContent, /ChatGPT|API key|Terminal|npm|Not now/)
  await view.change(() => commandButton()!.click())
  assert.equal(at(), 'launcher')
  await view.change(() => typed(''))
  assert.equal(at(), 'pi')
  assert.deepEqual(commands, [])

  launch = async () => ({ ...pi, source: 'configured', launcher: 'team-pi' })
  await view.change(() => commandButton()!.click())
  await view.change(() => typed('team-pi'))
  assert.deepEqual(commands, [{ command: 'team-pi' }])
  assert.equal(at(), 'subscription')
  assert.doesNotMatch(view.container.textContent, /ChatGPT|API key/)
  await view.change(() => { home.models = online; state().note({}) })
  assert.equal(at(), 'found')
})
