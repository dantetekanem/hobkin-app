import { expect } from 'bun:test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { test } from 'node:test'
import { createElement, type ButtonHTMLAttributes } from 'react'
import { listMachines, type PoolLink } from 'hobkin/src/cli/pool/machines.mjs'
import { runCommand as runHostCommand } from '../../host/src/commands.ts'
import { poolHandlers } from '../../host/src/pool.ts'
import { temporaryDirectory } from '../../host/test/support.ts'
import { mountView, passing, readViews } from './view-draws.ts'

type Node = Awaited<ReturnType<typeof mountView>>['container']
type Field = { name: string; value: string; onChange: (event: { target: { value: string } }) => void }

function find(root: Node, tag: string, text: string): Node | undefined {
  if (root.tagName === tag && (tag === 'BUTTON' ? root.textContent === text : root.textContent.includes(text))) return root
  for (const child of root.childNodes) {
    const match = find(child, tag, text)
    if (match) return match
  }
}

test('Settings adds a second destination, changes only its grant, and confirms removal separately', async t => {
  const home = temporaryDirectory(t)
  const cwd = join(home, 'project')
  mkdirSync(cwd)
  const state = { link: 'open', snapshotReady: true, home, epoch: 1, snapshot: { work: { projects: [{ name: 'Demo', path: cwd }] } } }
  const workers = new Map(['studio', 'mini'].map(name => [name, { id: crypto.randomUUID() }]))
  const link: PoolLink = { async call(machine, request) {
    if (request.op === 'unpair') return { ok: false, message: 'offline' }
    const ok = request.op === 'hello' || (request.op === 'pair' && request.code === '2345-6789')
    return { ok: true, reply: { ok, open: true, worker: workers.get(machine.name), slots: 1 } }
  } }
  const host = poolHandlers(() => home, { live: true, real: true, link })
  const grants = () => listMachines(home).map(worker => [worker.name, worker.projects])
  expect(await runHostCommand(host, 'pool.pair', { name: 'studio', destination: 'worker@studio', code: '2345-6789' })).toEqual({ ok: true, value: { name: 'studio' } })
  const calls: string[] = []
  const fields = new Map<string, Field>()
  readViews({
    'features/settings/SettingsScreen.tsx': { Tile: passing },
    'components/ui/button.tsx': { Button: ({ children, disabled, onClick }: ButtonHTMLAttributes<HTMLButtonElement>) => createElement('button', { disabled, onClick }, children) },
    'components/ui/input.tsx': { Input: (field: Field) => { fields.set(field.name, field); return null } },
    'lib/host/hooks.ts': { useHost: (select: (host: typeof state) => unknown) => select(state) },
    'lib/host/client.ts': {
      hostStore: { getState: () => state },
      runCommand: async (command: string, args?: unknown) => {
        calls.push(command)
        const result = await runHostCommand(host, command, args)
        if (!result.ok) throw Error(result.error.message)
        return result.value
      },
    },
  })
  const { ExternalComputeTile } = await import('../src/features/settings/ExternalComputeTile.tsx')
  const view = await mountView(() => createElement(ExternalComputeTile))
  const click = (label: string, root = view.container) => view.change(() => {
    const button = find(root, 'BUTTON', label)
    if (!button) throw Error(`Cannot find button: ${label}`)
    button.click()
  })
  try {
    expect(calls).toEqual([])
    await click('Manage workers')
    expect(view.container.textContent).toContain('worker@studio')
    await view.change(() => {
      for (const [name, value] of Object.entries({ name: 'mini', destination: 'worker@mini', code: '2345-6789' })) {
        const field = fields.get(name)
        if (!field) throw Error(`Missing pairing field: ${name}`)
        field.onChange({ target: { value } })
      }
    })
    await click('Pair')
    expect(fields.get('code')?.value).toBe('')
    expect(calls).toEqual(['pool.destinations', 'pool.pair', 'pool.destinations'])
    expect(grants()).toEqual([['mini', []], ['studio', []]])
    const mini = find(view.container, 'LI', 'worker@mini')!
    await click('Grant access', mini)
    expect(grants()).toEqual([['mini', [cwd]], ['studio', []]])
    const studio = find(view.container, 'LI', 'worker@studio')!
    await click('Remove destination', studio)
    expect(calls).not.toContain('pool.remove')
    await click('Confirm removal', studio)
    expect(calls.slice(-2)).toEqual(['pool.remove', 'pool.destinations'])
    expect(view.container.textContent).toContain('worker@mini')
    expect(view.container.textContent).not.toContain('worker@studio')
    expect(view.container.textContent).toContain('did not confirm unpairing')
    expect(grants()).toEqual([['mini', [cwd]]])
  } finally {
    await view.unmount()
  }
})
