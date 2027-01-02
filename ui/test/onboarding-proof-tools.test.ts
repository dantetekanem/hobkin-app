import assert from 'node:assert/strict'
import { test } from 'node:test'
import { lineAfterProofTools } from '../src/features/onboarding/proof-tools-line.ts'

test('setup distinguishes a usable model checker from a missing proof system', () => {
  const report =
    'Installed Java 21.0.13.1+2 into /tmp/home/tools/java and TLC 1.7.4 into /tmp/home/tools/tla/tla2tools.jar, each checked by its pinned checksum. The download of TLAPS 1.6.0-pre failed with HTTP 404. hobkin kept no TLAPS.'
  assert.match(lineAfterProofTools({ ok: true, partial: true, message: report })!, /TLAPS.*Check this Mac/)
  assert.equal(lineAfterProofTools({ ok: true, message: 'Tools ready.' }), null)
})

test('a failed setup is one short line with no paths, versions or checksums, and says where to try again', () => {
  const line = lineAfterProofTools({ ok: false, message: 'The download of Java 21.0.13.1+2 failed: fetch failed into /tmp/home/tools/java.' })
  assert.ok(line)
  assert.doesNotMatch(line, /\/|\d+\.\d+|checksum|sha/i)
  assert.match(line, /Check this Mac/)
  assert.ok(line.length <= 110, `${line.length} characters`)
})

test('first-run setup defaults automaticTools to false so proof tools never auto-download before user consent', async () => {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location')
  Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  try {
    const { useSetup } = await import('../src/features/onboarding/store.ts')
    const before = useSetup.getState()
    assert.equal(before.automaticTools, false, 'initial first-run state must not auto-install proof tools')
    before.openSetup()
    assert.equal(useSetup.getState().automaticTools, false, 'reopening setup must not auto-install proof tools')
    useSetup.setState({ open: false })
    useSetup.getState().openForInspection()
    assert.equal(useSetup.getState().automaticTools, false, 'inspection must not auto-install proof tools')
    useSetup.setState(before)
  } finally {
    if (previous) Object.defineProperty(globalThis, 'location', previous)
    else Reflect.deleteProperty(globalThis, 'location')
  }
})
