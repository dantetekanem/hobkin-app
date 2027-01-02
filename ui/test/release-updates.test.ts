import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spyOn } from 'bun:test'
import { createElement } from 'react'
import { toast } from 'sonner'
import { presentReleaseOffer } from '../src/features/update/offer.ts'
import { mountView } from './view-draws.ts'
import { updater } from '../src/lib/native.ts'
import { windowUpdates, WindowUpdates } from '../src/lib/window-updates.ts'
import { checkForUpdates, chooseUpdate, useReleaseUpdate, watchReleaseUpdates } from '../src/features/update/release.ts'
import { ReleaseUpdates } from '../src/features/settings/ReleaseUpdates.tsx'

const offer = { state: 'offer', version: '1.2.3', revision: 1 } as const

test('automatic discovery asks before downloading, decline consumes the offer, a manual retry needs fresh consent', async () => {
  let emit = (_: unknown) => {}
  const held = new WindowUpdates()
  const choice = Promise.withResolvers<unknown>()
  const check = spyOn(updater, 'check').mockResolvedValue({ ...offer, revision: 3 })
  const choose = spyOn(updater, 'choose').mockResolvedValueOnce({ state: 'idle', revision: 2 }).mockImplementation(() => choice.promise)
  const restart = spyOn(updater, 'restart').mockResolvedValue(undefined)
  const spies = [check, choose, restart,
    spyOn(updater, 'status').mockResolvedValue({ state: 'idle', revision: 0 }),
    spyOn(updater, 'onChange').mockImplementation(async notify => { emit = notify; return () => {} }),
    spyOn(windowUpdates, 'request').mockImplementation(held.request.bind(held)),
  ]
  const view = await mountView(() => createElement(ReleaseUpdates))
  let stop = () => {}
  const button = (label: string) => {
    const control = [...view.container.querySelectorAll('button')].find(node => node.textContent === label)
    assert.ok(control, `Expected ${label}: ${view.container.textContent}`)
    return control
  }
  try {
    await checkForUpdates()
    assert.equal(view.container.querySelector('button'), null)
    await view.change(() => { stop = watchReleaseUpdates() })
    assert.equal(check.mock.calls.length, 0)
    await view.change(() => emit(offer))
    assert.match(view.container.textContent, /New version released, update\?/)
    assert.match(view.container.textContent, /1\.2\.3/)
    assert.equal(choose.mock.calls.length, 0)
    await view.change(() => button('Not now').click())
    assert.deepEqual(choose.mock.calls, [['1.2.3', 1, 'decline']])
    await view.change(() => emit(offer))
    await view.change(() => button('Check for Updates').click())
    assert.equal(check.mock.calls.length, 1)
    await view.change(() => { void chooseUpdate(offer, 'update') })
    assert.equal(choose.mock.calls.length, 1)
    await view.change(() => { const update = button('Update'); update.click(); update.click() })
    assert.deepEqual(choose.mock.calls[1], ['1.2.3', 3, 'update'])
    assert.equal(choose.mock.calls.length, 2)
    await view.change(() => emit({ state: 'ready', version: '2.0.0', revision: 5 }))
    assert.notEqual(useReleaseUpdate.getState().state, 'ready')
    await view.change(() => emit({ ...offer, state: 'ready', revision: 5 }))
    await view.change(() => choice.resolve({ ...offer, state: 'installing', revision: 4 }))
    assert.equal(restart.mock.calls.length, 0)
    held.setDrafts(true)
    await view.change(() => button('Restart Hobkin').click())
    assert.equal(restart.mock.calls.length, 0)
    await view.change(() => held.setDrafts(false))
    assert.deepEqual(restart.mock.calls, [['1.2.3']])
  } finally {
    stop()
    for (const spy of spies) spy.mockRestore()
    await view.unmount()
    useReleaseUpdate.setState({ state: 'disabled' }, true)
  }
})

test('Settings retries failed and empty checks; a late check cannot overwrite a newer offer', async () => {
  const pending = Promise.withResolvers<unknown>()
  let emit = (_: unknown) => {}
  const check = spyOn(updater, 'check').mockRejectedValueOnce('Feed unavailable')
    .mockResolvedValueOnce({ state: 'current', revision: 1 }).mockImplementation(() => pending.promise)
  const spies = [check,
    spyOn(updater, 'status').mockResolvedValue({ state: 'idle', revision: 0 }),
    spyOn(updater, 'onChange').mockImplementation(async notify => { emit = notify; return () => {} }),
  ]
  const view = await mountView(() => createElement(ReleaseUpdates))
  let stop = () => {}
  const click = () => view.container.querySelector('button')!.click()
  try {
    await view.change(() => { stop = watchReleaseUpdates() })
    await view.change(click)
    assert.match(view.container.textContent, /Feed unavailable/)
    await view.change(click)
    assert.match(view.container.textContent, /up to date/)
    await view.change(() => { click(); click() })
    assert.equal(view.container.querySelector('button')!.disabled, true)
    assert.equal(check.mock.calls.length, 3)
    await view.change(() => emit({ ...offer, revision: 3 }))
    await view.change(() => pending.resolve({ state: 'current', revision: 2 }))
    assert.deepEqual(useReleaseUpdate.getState(), { ...offer, revision: 3 })
  } finally {
    stop()
    for (const spy of spies) spy.mockRestore()
    await view.unmount()
    useReleaseUpdate.setState({ state: 'disabled' }, true)
  }
})

test('the automatic notice binds both actions to its exact offer, even after replacement', async () => {
  const choose = spyOn(updater, 'choose').mockResolvedValue({ state: 'idle', revision: 3 })
  const frame = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  Object.defineProperty(globalThis, 'requestAnimationFrame', {
    configurable: true, value: (callback: () => void) => { queueMicrotask(callback); return 1 },
  })
  const next = { ...offer, version: '1.2.4', revision: 2 }
  let dismiss = () => {}
  function action(name: 'action' | 'cancel', version: string) {
    const notice = toast.getToasts().find(value => 'description' in value && value.description === `Hobkin ${version}`)
    assert.ok(notice && 'title' in notice)
    assert.equal(notice.title, 'New version released, update?')
    const control = notice[name]
    assert.ok(control && typeof control === 'object' && 'onClick' in control)
    assert.equal(control.label, name === 'action' ? 'Update' : 'Not now')
    return () => { Reflect.apply(control.onClick, control, []) }
  }
  try {
    useReleaseUpdate.setState(offer, true)
    dismiss = presentReleaseOffer(offer, 'update')
    const stale = action('action', offer.version)
    dismiss()
    useReleaseUpdate.setState(next, true)
    dismiss = presentReleaseOffer(next, 'update')
    stale()
    assert.equal(choose.mock.calls.length, 0)
    action('cancel', '1.2.4')()
    await Promise.resolve()
    assert.deepEqual(choose.mock.calls, [['1.2.4', 2, 'decline']])
  } finally {
    choose.mockRestore()
    dismiss()
    if (frame) Object.defineProperty(globalThis, 'requestAnimationFrame', frame)
    else Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    useReleaseUpdate.setState({ state: 'disabled' }, true)
  }
})

test('a decline reply cannot promote a release to installed', async () => {
  const choose = spyOn(updater, 'choose').mockResolvedValue({ ...offer, state: 'ready', revision: 2 })
  try {
    useReleaseUpdate.setState(offer, true)
    await chooseUpdate(offer, 'decline')
    assert.equal(useReleaseUpdate.getState().state, 'failed')
  } finally {
    choose.mockRestore()
    useReleaseUpdate.setState({ state: 'disabled' }, true)
  }
})
