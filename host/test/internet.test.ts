import { expect, test } from 'bun:test'
import { internetReachable } from '../src/internet.ts'

test('one unreachable site is not an internet outage; even an HTTP error proves a connection', async () => {
  const sites: string[] = []
  expect(await internetReachable(async url => {
    sites.push(new URL(url).hostname)
    if (sites.length === 1) throw Error('timed out')
    return new Response(null, { status: 503 })
  })).toBe(true)
  expect(new Set(sites).size).toBe(2)
  expect(await internetReachable(async () => { throw Error('no route') })).toBe(false)
})
