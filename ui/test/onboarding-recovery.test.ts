import assert from 'node:assert/strict'
import { after, afterEach, beforeEach, mock, test } from 'node:test'
import { createElement as h, useEffect, type ComponentProps } from 'react'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'
import { sampleGoalCards } from '../src/features/onboarding/sample-cards.ts'
import { beatOf, type Answers, type BeatId, type Facts } from '../src/features/onboarding/story.ts'
import { cardPicksOf, cardsInOrder, keepCard, NO_PICKS } from '../src/features/onboarding/cards.ts'
import type { Goal, SetupSaved } from '#shared/protocol/setup.ts'
import type { CardsScreen } from '../src/features/onboarding/CardsScreen.tsx'

// Real story, store, card rules and hand-off. Only the host, presentation and chat delivery are stand-ins.
const pi = { installed: true, matches: true, packages: [] }
const home = { home: 'first', epoch: 1, messages: [], link: 'open', model: 'live', owner: { state: 'live' }, snapshot: { busy: false, schedules: [] }, signIn: { status: 'signed-in' } }
let saved: SetupSaved | null
let profile: Promise<unknown>
let reads: number, failPi: boolean
let firstModels: Promise<unknown>, saves: number
let follow: ((id: string, answer: { value: string }) => Promise<string | null>) | undefined
let question: { id: string; revision: string; from: string; question: string; choices: { value: string; label: string }[] } | null
let answered: unknown[]
let sends: string[]
let outcome: boolean | 'unknown'
let tours: number
let pick: (answers: string[]) => void, choose: (choice: string) => void, typed: (text: string) => Promise<string | null>
let done: () => void, cards: ComponentProps<typeof CardsScreen> | undefined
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
      return pi
    case 'claude-code.read': return { status: {} }
    case 'setup.saved': return saved
    case 'setup.watchers': return { goals: sampleGoalCards(args.goals) }
    case 'setup.save': saved = args; return args
    case 'setup.telemetry': return {}
    case 'tiers.first': saves++; return firstModels
    case 'profile.set': return profile
    default: throw Error('Unexpected command ' + key)
  }
}
readViews({
  'app/keys.ts': { focusInput() {} }, 'app/setup-controls-window.ts': { bindSetupControls() {}, cleanSetupInput() {} },
  'app/still.ts': { useStill: () => true }, 'avatar/pets.ts': { isPet: () => false, PET_TOP: {}, PET_TOP_Y: 38, PET_FOOT_Y: 223 },
  'avatar/use-pet.ts': { usePet: () => 'none' }, 'components/ui/kbd.tsx': { Kbd: passing },
  'components/ui/button.tsx': { Button: ({ children, onClick }: ComponentProps<'button'>) => h('button', { onClick }, children) },
  'features/chat/chat-store.ts': { useChat: { getState: () => ({ send, sendPlain: send }) } },
  'features/settings/store.ts': { useSettings: Object.assign(() => 'still', { getState: () => ({ setSound() {}, setUsageEvents() {} }) }) },
  'features/sound/index.ts': { play() {}, wakeStory() {} }, 'features/tour/store.ts': { useTour: { getState: () => ({ startWith: () => ++tours }) } },
  'lib/host/index.ts': {
    answerQuestion(...args: unknown[]) { answered = args }, hostStore: { getState: () => home }, isLive: () => true, runCommand: async (key: string, args: SetupSaved) => reply(key, args),
    useHasHost: () => true, useHost: (read: (state: typeof home) => unknown) => read(home),
    useModels: () => ({ providers: [{ name: 'A', id: 'a', connected: true }], models: [{ provider: 'a', id: 'test' }], ready: true }), usePendingQuestion: () => question,
  },
  'lib/motion.ts': { spring: {}, tween: {} }, 'lib/utils.ts': { cn: () => '' },
  'features/routines/host-data.ts': { routinesFromHost: () => ({ routines: [] }) },
  'features/onboarding/Actor.tsx': { Actor: ({ onArrived }: { onArrived: () => void }) => { useEffect(onArrived, []); return null } },
  'features/onboarding/AnswerField.tsx': { AnswerField: ({ onAnswer }: { onAnswer: typeof typed }) => { typed = onAnswer; return null } },
  'features/onboarding/Bubble.tsx': { Bubble: () => null, saidAfter: () => 0 },
  'features/onboarding/CardsScreen.tsx': { CardsScreen: (props: ComponentProps<typeof CardsScreen>) => { cards = props; return null } },
  'features/onboarding/Choices.tsx': { Choices: ({ onChoose }: { onChoose: typeof choose }) => { choose = onChoose; return null } },
  'features/onboarding/ConnectPanel.tsx': { ConnectPanel: () => null }, 'features/onboarding/FollowUps.tsx': { FollowUps: ({ onAnswer }: { onAnswer: typeof follow }) => { follow = onAnswer; return null } },
  'features/onboarding/NeedsPanel.tsx': { NeedsPanel: ({ onDone }: { onDone: typeof done }) => { done = onDone; return null } },
  'features/onboarding/PickCloud.tsx': { PickCloud: ({ onAnswer }: { onAnswer: typeof pick }) => { pick = onAnswer; return null } },
  'features/onboarding/PiPanel.tsx': { PiPanel: () => null }, 'features/onboarding/use-proof-tools.ts': { useProofTools: () => null },
  'features/onboarding/World.tsx': { World: passing, WORLD_TIMES: {} },
  'motion/react': { motion: stillMotion, MotionConfig: passing, AnimatePresence: passing },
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

async function start(at: BeatId = 'goals', trail: BeatId[] = []) {
  state().openSetup()
  const answers: Answers = { replies: {}, computer: 'personal' }
  useSetup.setState({ tale: { at, line: beatOf(at, answers, facts()).lines.length - 1, trail, ended: null }, answers })
  view = await mountView(() => h(Storyteller), true)
  document.querySelector = () => null
}
const go = () => view.change(() => view.container.querySelector('[data-setup-step]')!.click())
const back = () => view.change(() => state().tell('back', facts()))
const at = () => state().tale.at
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
  await view.change(() => done())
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
  failPi = false
  await go()
  assert.equal(at(), 'subscription')
  assert.equal(reads, 2)
  assert.ok(state().pi?.matches)
  await go()
  assert.equal(at(), 'found')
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
