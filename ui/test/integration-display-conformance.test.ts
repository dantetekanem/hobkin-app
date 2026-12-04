import assert from 'node:assert/strict'
import { test } from 'node:test'
import { INTEGRATIONS_UNKNOWN } from '../../shared/integrations/wire.ts'
import type { ConfiguredServer } from '#shared/integrations/types.ts'
import { shownServers } from '../src/features/integrations/source.ts'

const server = (name: string): ConfiguredServer => ({ name, entry: { command: 'example' }, state: 'off', tools: [], error: null })
const sample = [server('sample')]
const readings = [null, INTEGRATIONS_UNKNOWN, { ...INTEGRATIONS_UNKNOWN, servers: [server('host')] }]

test('IntegrationDisplay traces preserve exclusive source across connection and reading changes', () => {
  const check = (project: typeof shownServers) => {
    for (const live of [false, true]) {
      for (const reading of readings) {
        for (const nextLive of [false, true]) {
          for (const nextReading of readings) {
            if (nextLive !== live && nextReading !== reading) continue
            for (const [connected, pi] of [[live, reading], [nextLive, nextReading]] as const) {
              const names = project({ live: connected, pi, sample }).map(s => s.name)
              assert.deepEqual(names, connected ? (pi?.servers.map(s => s.name) ?? []) : ['sample'])
            }
          }
        }
      }
    }
  }
  check(shownServers)
  assert.throws(() => check(({ sample }) => sample), assert.AssertionError)
})
