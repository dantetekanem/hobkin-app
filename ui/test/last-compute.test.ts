import { expect, test } from 'bun:test'
import { lastCompute, rememberCompute, type ComputeScope } from '../src/features/hobkins/last-compute.ts'

const chat: ComputeScope = { home: '/home', project: '/project', form: 'chat' }
const worker = { name: 'studio', workerId: 'af9846df-9fdb-443d-a4e7-221e36ab77b9', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
const local = { machine: null, subagents: null }

function windowStorage() {
  const values = new Map<string, string>()
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
  }
}

test('a new launch remembers the exact worker and child choice for this home, project and form only', () => {
  const storage = windowStorage()
  expect(lastCompute(chat, storage)).toEqual(local)
  rememberCompute(chat, { machine: worker, subagents: null }, storage)
  const ludicrous = { ...chat, form: 'ludicrous' as const }
  expect(lastCompute(ludicrous, storage)).toEqual(local)
  expect(lastCompute({ ...chat, project: '/other' }, storage)).toEqual(local)
  expect(lastCompute({ ...chat, home: '/another-home' }, storage)).toEqual(local)

  rememberCompute(ludicrous, { machine: null, subagents: worker }, storage)
  expect(lastCompute(chat, storage)).toEqual({ machine: worker, subagents: null })
  expect(lastCompute(ludicrous, storage)).toEqual({ machine: null, subagents: worker })
  rememberCompute(ludicrous, local, storage)
  expect(lastCompute(ludicrous, storage)).toEqual(local)
})

test('Home remembers worker workspace defaults but not an executable authorization', () => {
  const storage = windowStorage()
  const scope = { ...chat, project: null }
  const workspace = { name: 'custom', source: 'empty' as const, testing: true }
  rememberCompute(scope, { machine: worker, subagents: null, workspace }, storage)
  expect(lastCompute(scope, storage)).toEqual({ machine: worker, subagents: null, workspace: { ...workspace, testing: false } })
  expect(lastCompute(chat, storage)).toEqual(local)
})

test('without storage or a complete scope a form still opens locally', () => {
  const blocked = { getItem() { throw Error('Storage unavailable') }, setItem() { throw Error('Storage unavailable') } }
  expect(() => rememberCompute(chat, { machine: worker, subagents: worker }, blocked)).not.toThrow()
  expect(lastCompute(chat, blocked)).toEqual(local)
  const storage = windowStorage()
  const disconnected = { ...chat, home: null }
  rememberCompute(disconnected, { machine: worker, subagents: worker }, storage)
  expect(lastCompute(disconnected, storage)).toEqual(local)
})
