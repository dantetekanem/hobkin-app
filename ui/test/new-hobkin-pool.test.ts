import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { PoolMachine } from '#shared/protocol/pool.ts'
import { MachineAvailability } from '../src/features/hobkins/delegation-machines.tsx'

const studio: PoolMachine = { name: 'studio', eligible: true, revoked: false, reachable: true, occupied: 1, slots: 3, free: 2 }

function withMachines(...machines: PoolMachine[]) {
  return renderToStaticMarkup(createElement(MachineAvailability, {
    reading: { status: 'live', snapshot: { machines, jobs: [] } }, homeFolder: false,
  }))
}

test('Cmd+N lists destinations independently of the folder but offers project capacity only with a grant', () => {
  const sheet = withMachines(studio, { ...studio, name: 'other-project', eligible: false }, { ...studio, name: 'revoked', revoked: true })
  expect(sheet).toContain('This Mac')
  expect(sheet).toContain('studio')
  expect(sheet).toContain('2 of 3 slots free')
  expect(sheet).toContain('other-project')
  expect(sheet).toContain('Not allowed for this folder')
  expect(sheet.match(/2 of 3 slots free/g)).toHaveLength(1)
  expect(sheet).not.toContain('revoked')
})

test('External compute lists paired destinations without choosing a project or implying it has a grant', () => {
  const machines = [
    { ...studio, eligible: false },
    { ...studio, name: 'mini', eligible: false },
    { ...studio, name: 'retired', revoked: true },
  ]
  const panel = renderToStaticMarkup(createElement(MachineAvailability, {
    reading: { status: 'live', snapshot: { machines, jobs: [] } }, homeFolder: true,
  }))
  expect(panel).toContain('studio')
  expect(panel).toContain('mini')
  expect(panel).not.toContain('retired')
  expect(panel.match(/2 of 3 slots free/g)).toHaveLength(2)
})

test('the availability picker selects the only paired destination, but does not guess between two', () => {
  const one = withMachines(studio, { ...studio, name: 'retired', revoked: true })
  expect(one).toMatch(/<option[^>]*value="studio"[^>]*selected/)
  const two = withMachines(studio, { ...studio, name: 'mini' })
  expect(two).toMatch(/<option[^>]*value=""[^>]*selected/)
})

test('an offline or unchecked worker does not offer its nominally free slots', () => {
  const sheet = withMachines({ ...studio, reachable: false }, { ...studio, name: 'mini', reachable: null })
  expect(sheet).toContain('Offline · 3 slots')
  expect(sheet).toContain('Status unknown · 3 slots')
  expect(sheet).not.toContain('slots free')
  expect(withMachines({ ...studio, free: 0, occupied: 3 })).toContain('0 of 3 slots free · Busy')
})

test('missing host support is not presented as an empty pool', () => {
  const sheet = renderToStaticMarkup(createElement(MachineAvailability, {
    reading: { status: 'older-host', snapshot: null }, homeFolder: false,
  }))
  expect(sheet).toContain('newer host')
  expect(sheet).not.toContain('No destinations paired yet')
})
