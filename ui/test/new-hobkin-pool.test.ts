import { expect, test } from 'bun:test'
import type { PoolMachine, PoolTarget } from '#shared/protocol/pool.ts'
import { chatComputeArgs, packetComputeArgs, soleAvailableWorker } from '../src/features/hobkins/delegation-machines.tsx'

const target: PoolTarget = { name: 'studio', workerId: 'c1c7a037-7b55-4c8a-b643-c09016bce890', pairedAt: '2026-12-03T01:00:00.000Z', pairingId: 'a'.repeat(64) }
const capable: PoolMachine = { ...target, eligible: true, revoked: false, reachable: true, occupied: 1, slots: 3, free: 2, capabilities: ['durable-chat-v1', 'owned-subagent-v1', 'ludicrous-packet-v1'] }
const reading = (machine: PoolMachine = capable) => ({ status: 'live' as const, snapshot: { machines: [machine], jobs: [] } })

test('launch arguments retain exact worker identity and separate parent and child authorization', () => {
  expect(chatComputeArgs(reading(), { machine: target, subagents: null }, true)).toEqual({ machine: target })
  expect(chatComputeArgs(reading(), { machine: null, subagents: target }, true)).toEqual({ subagentMachine: target })
  expect(chatComputeArgs(reading(), { machine: target, subagents: target }, true)).toBeNull()
  expect(chatComputeArgs(reading(), { machine: target, subagents: null }, false)).toBeNull()
  expect(chatComputeArgs({ status: 'older-host', snapshot: null }, { machine: null, subagents: null }, false)).toEqual({})
})

test('saved targets must never launch after their identity, capability or grant stops matching', () => {
  const choices = { machine: target, subagents: null }
  for (const change of [{ workerId: 'changed' }, { pairedAt: '2026-12-04T00:00:00.000Z' }, { pairingId: 'b'.repeat(64) }, { pairingId: undefined }, { name: 'renamed' }, { eligible: false }, { revoked: true }, { reachable: null }, { reachable: false }, { free: 0 }, { capabilities: undefined }, { workerId: undefined }]) {
    expect(chatComputeArgs(reading({ ...capable, ...change }), choices, true)).toBeNull()
  }
  expect(chatComputeArgs(reading({ ...capable, capabilities: ['owned-subagent-v1'] }), choices, true)).toBeNull()
  expect(chatComputeArgs({ status: 'loading', snapshot: null }, choices, true)).toBeNull()
})

test('empty workspaces need a current pairing and workspace capability, not a Mac project grant', () => {
  const workspace = { name: 'my_workspace', source: 'empty' as const, testing: false }
  const choices = { machine: target, subagents: null }
  const worker = { ...capable, eligible: false, capabilities: ['workspace-chat-v1'] as PoolMachine['capabilities'] }
  expect(chatComputeArgs(reading(worker), choices, true, workspace)).toEqual({ machine: target, workspace })
  expect(chatComputeArgs(reading(worker), choices, true, { ...workspace, source: 'project' })).toBeNull()
  expect(chatComputeArgs(reading(worker), choices, true, { ...workspace, testing: true })).toBeNull()
  expect(chatComputeArgs(reading(worker), choices, true, { ...workspace, name: '../bad' })).toBeNull()
  expect(chatComputeArgs(reading({ ...worker, revoked: true }), choices, true, workspace)).toBeNull()
  expect(chatComputeArgs(reading({ ...worker, capabilities: ['test-chat-v1'] }), choices, true, { ...workspace, testing: true })).toEqual({ machine: target, workspace: { ...workspace, testing: true } })
})

test('remote packet submission must bind the approved exact run and current worker', () => {
  expect(packetComputeArgs(reading(), target, 'run-1', true)).toEqual({ workerMachine: target, runId: 'run-1' })
  expect(packetComputeArgs(reading(), null, 'run-1', true)).toEqual({})
  expect(packetComputeArgs(reading(), target, '', true)).toBeNull()
  expect(packetComputeArgs(reading({ ...capable, reachable: false }), target, 'run-1', true)).toBeNull()
  expect(packetComputeArgs(reading({ ...capable, capabilities: ['durable-chat-v1'] }), target, 'run-1', true)).toBeNull()
})

test('a native-only machine is never the worker chosen for the user, nor a Pi destination', () => {
  const mac: PoolMachine = { ...capable, capabilities: ['native-mac-v1'] }
  expect(soleAvailableWorker(reading(mac), true)).toBeNull()
  expect(chatComputeArgs(reading(mac), { machine: target, subagents: null }, true)).toBeNull()
  expect(chatComputeArgs(reading(mac), { machine: target, subagents: null }, true, { name: 'project', source: 'project', testing: false })).toBeNull()
})
