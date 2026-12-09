import assert from 'node:assert/strict'
import { test } from 'node:test'
import { HostConnection } from '../src/lib/host/connection.ts'
import { nativeBrowserValue, useNativeBrowser } from '../src/features/settings/native-browser.ts'

test('Use native Hobkin browser reads off by default, saves a toggle and rolls back on failure', async (t) => {
  const calls: unknown[] = []
  let refuse = false
  t.mock.method(HostConnection.prototype, 'command', async (name: string, args: Record<string, unknown>) => {
    calls.push([name, args])
    if (name === 'native-browser.read') return { on: false }
    if (refuse) throw new Error('config.json could not be written.')
    return { on: args.on }
  })
  useNativeBrowser.setState({ on: null, saving: false, problem: null })

  assert.equal(nativeBrowserValue(null), 'Off', 'until hobkin answers it reads as off, matching fresh homes')
  await useNativeBrowser.getState().load()
  assert.equal(useNativeBrowser.getState().on, false)
  assert.equal(nativeBrowserValue(false), 'Off')

  await useNativeBrowser.getState().turn(true)
  assert.deepEqual(calls, [['native-browser.read', {}], ['native-browser.set', { on: true }]])
  assert.equal(useNativeBrowser.getState().on, true)
  assert.equal(nativeBrowserValue(true), 'On')
  assert.equal(useNativeBrowser.getState().problem, null)

  refuse = true
  const turning = useNativeBrowser.getState().turn(false)
  assert.equal(useNativeBrowser.getState().on, false, 'the switch moves at once')
  assert.equal(useNativeBrowser.getState().saving, true)
  await turning
  assert.equal(useNativeBrowser.getState().on, true, 'and goes back when hobkin did not save it')
  assert.equal(useNativeBrowser.getState().saving, false)
  assert.match(useNativeBrowser.getState().problem ?? '', /Not saved: config\.json could not be written\./)
})

test('an integration status reread cannot overwrite a browser click while it is saving', async (t) => {
  let writes = 0, reads = 0
  let release!: () => void
  const writing = new Promise<void>(resolve => { release = resolve })
  t.mock.method(HostConnection.prototype, 'command', async (name: string, args: Record<string, unknown>) => {
    if (name === 'native-browser.read') { reads++; return { on: false } }
    writes++; await writing; return { on: args.on }
  })
  useNativeBrowser.setState({ on: false, saving: false, problem: null })
  const turning = useNativeBrowser.getState().turn(true)
  assert.equal(useNativeBrowser.getState().on, true)
  await useNativeBrowser.getState().load()
  assert.equal(reads, 0)
  assert.equal(useNativeBrowser.getState().on, true)
  release()
  await turning
  assert.equal(useNativeBrowser.getState().on, true)
  assert.equal(writes, 1)
})
