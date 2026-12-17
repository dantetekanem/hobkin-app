import { describe, expect, test } from 'bun:test'
import { WindowUpdates } from '../src/lib/window-updates.ts'
import { HostSpeechHold } from '../../host/src/speech-hold.ts'

describe('speech protection', () => {
  test('silence and final processing keep the newest update waiting; unsaved text also blocks reload', async () => {
    const window = new WindowUpdates()
    const delivered: string[] = []
    const stopVoice = window.hold()
    const finalTranscript = window.hold()
    window.request('reload', () => delivered.push('obsolete'))
    window.request('reload', () => delivered.push('latest'))
    stopVoice()
    window.setDrafts(true)
    finalTranscript()
    expect(delivered).toEqual([])
    window.setDrafts(false)
    await Promise.resolve()
    expect(delivered).toEqual(['latest'])
  })

  test('an approved restart subsumes a queued window reload and blocks a new capture', async () => {
    const window = new WindowUpdates()
    const release = window.hold()
    const delivered: string[] = []
    window.request('reload', () => delivered.push('reload'))
    window.request('restart', () => delivered.push('restart'))
    release()
    await Promise.resolve()
    expect(delivered).toEqual(['restart'])
    expect(() => window.hold()).toThrow()
  })

  test('a capture or in-flight draft can take the hold before the queued reload is applied', async () => {
    const window = new WindowUpdates()
    let count = 0
    window.request('reload', () => ++count)
    const release = window.hold()
    await Promise.resolve()
    expect(count).toBe(0)
    release()
    window.setDrafts(true)
    await Promise.resolve()
    expect(count).toBe(0)
    window.setDrafts(false)
    await Promise.resolve()
    expect(count).toBe(1)
  })

  test('host admits before acknowledging, rejects stale releases, and reserves restart atomically', () => {
    const host = new HostSpeechHold()
    expect(host.acquire('voice')).toBe(true)
    expect(host.acquire('dictation')).toBe(true)
    host.release('stale')
    host.release('voice')
    expect(host.retire()).toBe(false)
    host.release('dictation')
    expect(host.retire()).toBe(true)
    expect(host.acquire('next')).toBe(false)
  })
})
