// Spec 086 (work while the Mac sleeps), A8 and A10: the window's side, through the real host commands in a temporary home.
import { expect } from 'bun:test'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createElement, type ButtonHTMLAttributes } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { listMachines, type PoolLink } from 'hobkin/src/cli/pool/machines.mjs'
import type { PoolOverview } from '#shared/protocol/pool.ts'
import { runCommand as runHostCommand } from '../../host/src/commands.ts'
import { poolHandlers } from '../../host/src/pool.ts'
import { temporaryDirectory } from '../../host/test/support.ts'
import { DelegatedJobs } from '../src/app/pool-jobs.tsx'
import { mountView, passing, readViews } from './view-draws.ts'

type Node = Awaited<ReturnType<typeof mountView>>['container']
type Field = { name: string; value: string; disabled?: boolean; onChange: (event: { target: { value: string } }) => void }

function find(root: Node, tag: string, text: string): Node | undefined {
  if (root.tagName === tag && (tag === 'BUTTON' ? root.textContent === text : root.textContent.includes(text))) return root
  for (const child of root.childNodes) {
    const match = find(child, tag, text)
    if (match) return match
  }
}

test('a job in a line reads as waiting in line on its machine with how many are ahead, never as running', async t => {
  const home = temporaryDirectory(t)
  const pool = join(home, 'runtime', 'pool')
  mkdirSync(join(pool, 'jobs'), { recursive: true })
  writeFileSync(join(pool, 'machines.json'), JSON.stringify({ studio: { name: 'studio', link: { kind: 'ssh', destination: 'worker@studio' }, token: 'private', slots: 1, projects: [], line: 2 } }))
  const record = (suffix: string, title: string, fields: object) => {
    const id = `job-00000000000${suffix}`
    writeFileSync(join(pool, 'jobs', `${id}.json`), JSON.stringify({ id, title, machine: 'studio', ...fields }))
  }
  record('1', 'First', { state: 'running' })
  record('2', 'Second', { state: 'accepted', line: { ahead: 0 } })
  record('3', 'Third', { state: 'accepted', line: { ahead: 1 } })
  record('4', 'Fourth', { state: 'accepted', line: { ahead: 2 }, contact: { lost: true } })

  const reading = await runHostCommand(poolHandlers(() => home), 'pool.overview', {})
  if (!reading.ok) throw Error(reading.error.message)
  const rows = renderToStaticMarkup(createElement(DelegatedJobs, { pool: reading.value as PoolOverview })).split('<li').slice(1)

  expect(rows.map(row => row.includes('Running'))).toEqual([true, false, false, false])
  expect(rows[1]).toContain('Waiting in line · studio · next to start')
  expect(rows[2]).toContain('Waiting in line · studio · 1 ahead')
  expect(rows[3]).toContain('Contact lost · studio')
  expect(rows.slice(1).some(row => row.includes('Accepted'))).toBe(false)
})

test('Settings shows each worker\'s line beside its slots and changes it in the registry placement reads', async t => {
  const home = temporaryDirectory(t)
  const state = { link: 'open', snapshotReady: true, home, epoch: 1, snapshot: { work: { projects: [] } } }
  const link: PoolLink = { async call(_machine, request) {
    return { ok: true, reply: { ok: request.op !== 'unpair', open: true, worker: { id: '6d08943b-f091-4ac6-8dcc-0c299e88ce95' }, slots: 1 } }
  } }
  const host = poolHandlers(() => home, { live: true, real: true, link })
  expect((await runHostCommand(host, 'pool.pair', { name: 'studio', destination: 'worker@studio', code: '2345-6789' })).ok).toBe(true)
  const calls: unknown[] = []
  const fields = new Map<string, Field>()
  readViews({
    'features/settings/SettingsScreen.tsx': { Tile: passing },
    'components/ui/button.tsx': { Button: ({ children, disabled, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', { disabled, onClick }, children) },
    'components/ui/input.tsx': { Input: (field: Field) => { fields.set(field.name, field); return null } },
    'lib/host/hooks.ts': { useHost: (select: (host: typeof state) => unknown) => select(state) },
    'lib/host/client.ts': {
      hostStore: { getState: () => state },
      runCommand: async (command: string, args?: unknown) => {
        calls.push(args === undefined ? command : [command, args])
        const result = await runHostCommand(host, command, args)
        if (!result.ok) throw Error(result.error.message)
        return result.value
      },
    },
  })
  const { ExternalComputeTile } = await import('../src/features/settings/ExternalComputeTile.tsx')
  const view = await mountView(() => createElement(ExternalComputeTile))
  const click = (label: string) => view.change(() => {
    const button = find(view.container, 'BUTTON', label)
    if (!button) throw Error(`Cannot find button: ${label}`)
    button.click()
  })
  const type = (value: string) => view.change(() => fields.get('line-studio')!.onChange({ target: { value } }))
  try {
    // The tile reads the machines as it opens.
    await view.change(() => {})
    expect(calls).toEqual(['pool.destinations'])
    expect(view.container.textContent).toContain('1 slot · no waiting line')
    expect(fields.get('line-studio')?.value).toBe('0')
    expect(find(view.container, 'BUTTON', 'Save line')?.attributes.disabled).toBeDefined()

    for (const wrong of ['65', '-1', '2.5', 'many', '']) {
      await type(wrong)
      await click('Save line')
    }
    expect(calls).toEqual(['pool.destinations'])

    await type('3')
    await click('Save line')
    expect(calls.slice(1)).toEqual([['pool.line', { name: 'studio', line: 3 }], 'pool.destinations'])
    expect(listMachines(home).map(worker => [worker.name, worker.line])).toEqual([['studio', 3]])
    expect(view.container.textContent).toContain('1 slot · up to 3 waiting')
    expect(fields.get('line-studio')?.value).toBe('3')
  } finally {
    await view.unmount()
  }
})
