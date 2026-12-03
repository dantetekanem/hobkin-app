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

test('Cmd+N shows delegation capacity only for workers allowed for the selected checkout', () => {
  const sheet = withMachines(studio, { ...studio, name: 'other-project', eligible: false }, { ...studio, name: 'revoked', revoked: true })
  expect(sheet).toContain('This Mac')
  expect(sheet).toContain('studio')
  expect(sheet).toContain('2 of 3 slots free')
  expect(sheet).not.toContain('other-project')
  expect(sheet).not.toContain('revoked')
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
  expect(sheet).not.toContain('No paired workers')
})
