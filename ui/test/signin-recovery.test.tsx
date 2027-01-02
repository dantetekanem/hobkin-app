import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ComponentProps } from 'react'
import { create } from 'zustand'
import { canUseModel, initialHostState, type HostState } from '../src/lib/host/state.ts'
import { mountView, passing, readViews, stillMotion } from './view-draws.ts'

const unavailable = { providers: [], models: [] }
const useHost = create<HostState>(() => ({ ...initialHostState, home: '/test', link: 'open', model: 'live', signIn: { status: 'signed-out' }, models: unavailable }))
const useView = create(() => ({ screen: 'home', openScreen: (screen: string) => useView.setState({ screen }) }))
const useSetup = create(() => ({ open: false, openSetup: () => useSetup.setState({ open: true }) }))
const useFirstModelsNote = create(() => ({ state: 'idle' }))
const calls: string[] = []
let answer: () => Promise<unknown> = async () => assert.fail('unexpected command')
readViews({
  'lib/host/index.ts': {
    useHost,
    useModels: () => ({ ...(useHost(s => s.models) ?? unavailable), ready: useHost(canUseModel), sample: false }),
    runCommand: async (command: string) => { calls.push(command); return answer() },
  },
  'app/view-store.ts': { useView },
  'features/onboarding/store.ts': { useSetup },
  'features/signin/first-models.ts': { useFirstModelsNote, readFirstModelsNote() {} },
  'features/signin/ConnectModels.tsx': { ConnectModels: () => <span>Provider choices</span> },
  'app/stops.ts': { useStops() {} },
  'avatar/Hob.tsx': { Hob: () => null },
  'components/ui/button.tsx': { Button: ({ children, disabled, onClick }: ComponentProps<'button'>) => <button disabled={disabled} onClick={onClick}>{children}</button> },
  'motion/react': { motion: stillMotion, AnimatePresence: passing },
})
const { useNeedsSignIn } = await import('../src/features/signin/SignInGate.tsx')
const { SignInScreen } = await import('../src/features/signin/SignInScreen.tsx')
const { UpdateModels } = await import('../src/features/settings/UpdateModels.tsx')

function Canvas() {
  const screen = useView(s => s.screen)
  if (useNeedsSignIn()) return <SignInScreen />
  return screen === 'settings' ? <section aria-label="Settings"><UpdateModels /></section> : <span>{screen}</span>
}

test('a finished setup without Pi offers recovery, keeps Settings usable and only installs on a press', async () => {
  calls.length = 0
  useHost.setState({ models: { ...unavailable, piMissing: true }, signIn: { status: 'signed-out' } })
  const view = await mountView(() => <Canvas />)
  const button = (name: string) => view.container.querySelectorAll('button').find(b => b.textContent === name)
  try {
    assert.ok(button('Install Pi for Hobkin'))
    await view.change(() => useView.setState({ screen: 'settings' }))
    assert.ok(view.container.querySelector('[aria-label="Settings"]'))
    assert.ok(button('Check Pi'))
    await view.change(() => button('Check Pi')!.click())
    assert.ok(button('Install Pi for Hobkin'))
    assert.deepEqual(calls, [])
    const pending = Promise.withResolvers<unknown>()
    answer = () => pending.promise
    await view.change(() => button('Install Pi for Hobkin')!.click())
    assert.ok(view.container.querySelectorAll('button').every(b => b.disabled))
    await view.change(() => pending.reject(Error('Could not download Pi.')))
    assert.match(view.container.textContent, /Could not download Pi/)
    answer = async () => ({ source: 'private', installed: true, matches: true, packages: [] })
    await view.change(() => button('Install Pi for Hobkin')!.click())
    assert.deepEqual(calls, ['setup.install-pi', 'setup.install-pi'])
    assert.equal(useSetup.getState().open, false)
    await view.change(() => useHost.setState({ signIn: { status: 'signed-in' }, models: {
      providers: [{ id: 'saved', name: 'Saved', connected: true }],
      models: [{ provider: 'saved', id: 'old', name: 'Old', thinking: [], contextWindow: null }],
    } }))
    assert.equal(view.container.textContent, 'home')
  } finally { await view.unmount() }
})

test('a sign-in in progress can be resumed from Settings without resetting it or asking for another catalog', async () => {
  calls.length = 0
  useHost.setState({ models: unavailable, signIn: { status: 'signing-in', provider: 'test', lines: [] } })
  useView.setState({ screen: 'settings' })
  const view = await mountView(() => <Canvas />)
  try {
    const resume = view.container.querySelectorAll('button').find(button => button.textContent === 'Continue sign-in')
    assert.ok(resume)
    await view.change(() => resume.click())
    assert.match(view.container.textContent, /Signing in to test/)
    assert.deepEqual(calls, [])
  } finally { await view.unmount(); useView.setState({ screen: 'home' }) }
})

test('an empty launcher catalog can be rechecked or changed, not replaced by private Pi', async () => {
  calls.length = 0
  useHost.setState({ models: unavailable, signIn: { status: 'signed-out' } })
  answer = async () => ({ source: 'configured', problem: 'Check the saved command.', matches: false })
  const view = await mountView(() => <SignInScreen />)
  const button = (name: string) => view.container.querySelectorAll('button').find(b => b.textContent === name)
  try {
    assert.ok(!button('Install Pi for Hobkin'))
    assert.ok(button('Look again'))
    await view.change(() => button('Look again')!.click())
    assert.deepEqual(calls, ['setup.pi'])
    assert.match(view.container.textContent, /Check the saved command/)
    await view.change(() => button('Open setup')!.click())
    assert.ok(useSetup.getState().open)
  } finally { await view.unmount(); useSetup.setState({ open: false }) }
})

test('a loading or failed catalog and a normal provider login are not evidence of missing Pi', async () => {
  calls.length = 0
  useHost.setState({ models: null, signIn: { status: 'signed-out', problem: { code: 'catalog', message: 'Try again.' } } })
  const view = await mountView(() => <SignInScreen />)
  try {
    assert.equal(view.container.querySelector('span')?.textContent, 'Provider choices')
    await view.change(() => useHost.setState({ models: { providers: [{ id: 'local', name: 'Local', connected: false }], models: [] }, signIn: { status: 'signed-out' } }))
    assert.equal(view.container.querySelector('span')?.textContent, 'Provider choices')
    assert.deepEqual(calls, [])
  } finally { await view.unmount() }
})
