import assert from 'node:assert/strict'
import { test } from 'node:test'
import { spyOn } from 'bun:test'
import { createElement } from 'react'
import { mountView } from './view-draws.ts'
import { updater } from '../src/lib/native.ts'
import { windowUpdates, WindowUpdates } from '../src/lib/window-updates.ts'
import { checkForUpdates, useReleaseUpdate, watchReleaseUpdates } from '../src/features/update/release.ts'
import { ReleaseUpdates } from '../src/features/settings/ReleaseUpdates.tsx'

test('a completed check retains the installed version even if the ready event has not arrived', async () => {
  const check = spyOn(updater, 'check').mockResolvedValue('1.2.3')
  try {
    await checkForUpdates()
    assert.equal(check.mock.calls.length, 0)
    useReleaseUpdate.setState({ state: 'idle' }, true)
    await checkForUpdates()
    assert.deepEqual(useReleaseUpdate.getState(), { state: 'ready', version: '1.2.3' })
    await checkForUpdates()
    assert.equal(check.mock.calls.length, 1)
  } finally {
    check.mockRestore()
    useReleaseUpdate.setState({ state: 'disabled' }, true)
  }
})

test('Settings checks only on demand, retries a missing feed and defers a ready restart behind drafts', async () => {
  let enabled = false
  let checks = 0
  let restarts = 0
  let emit = (_: unknown) => {}
  let check = Promise.withResolvers<string | null>()
  const holds = new WindowUpdates()
  const spies = [
    spyOn(updater, 'status').mockImplementation(async () => { if (!enabled) throw Error('disabled'); return null }),
    spyOn(updater, 'onReady').mockImplementation(async (notify) => { emit = notify; return () => {} }),
    spyOn(updater, 'check').mockImplementation(() => { checks++; return check.promise }),
    spyOn(updater, 'restart').mockImplementation(async () => { restarts++ }),
    spyOn(windowUpdates, 'request').mockImplementation(holds.request.bind(holds)),
  ]
  const view = await mountView(() => createElement(ReleaseUpdates))
  const shown: string[] = []
  let stop = () => {}
  const button = () => {
    const control = view.container.querySelector('button')
    assert.ok(control)
    return control
  }
  const status = () => view.container.querySelector('[role="status"]')!.textContent
  try {
    const watch = () => { stop = watchReleaseUpdates((version) => shown.push(version)) }
    await view.change(watch)
    assert.equal(view.container.querySelector('button'), null)
    stop()
    enabled = true
    await view.change(watch)
    assert.equal(checks, 0)
    assert.match(button().textContent, /check for updates/i)
    await view.change(() => { button().click(); button().click() })
    assert.equal(checks, 1)
    assert.equal(button().disabled, true)
    await view.change(() => check.reject('Hobkin couldn’t check for updates. Try again later.'))
    assert.match(status(), /couldn’t check/i)
    assert.equal(button().disabled, false)
    check = Promise.withResolvers()
    await view.change(() => button().click())
    await view.change(() => check.resolve(null))
    assert.match(status(), /up to date/i)
    assert.equal(checks, 2)
    check = Promise.withResolvers()
    await view.change(() => button().click())
    await view.change(() => emit({ version: '1.2.3' }))
    await view.change(() => check.resolve(null))
    assert.match(status(), /1\.2\.3/)
    assert.deepEqual(shown, ['1.2.3'])
    assert.match(button().textContent, /restart/i)
    assert.equal(restarts, 0)
    holds.setDrafts(true)
    await view.change(() => button().click())
    assert.equal(restarts, 0)
    await view.change(() => holds.setDrafts(false))
    assert.equal(restarts, 1)
    assert.equal(checks, 3)
  } finally {
    stop()
    for (const spy of spies) spy.mockRestore()
    await view.unmount()
    useReleaseUpdate.setState({ state: 'disabled' }, true)
  }
})
