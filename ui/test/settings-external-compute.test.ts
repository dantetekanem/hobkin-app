import { expect } from 'bun:test'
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

test('Settings lists your machines at once, adds one by its SSH address alone, and confirms removal separately', async t => {
  const home = temporaryDirectory(t)
  const state = { link: 'open', snapshotReady: true, home, epoch: 1, snapshot: {} }
  const workers = new Map(['studio', 'mini'].map(name => [name, { id: crypto.randomUUID() }]))
  const fresh = ['2345', '6789'].join('-')
  const link: PoolLink = {
    async newCode() { return { ok: true as const, code: fresh } },
    async call(machine, request) {
      if (request.op === 'unpair') return { ok: false, message: 'offline' }
      const ok = request.op === 'hello' || (request.op === 'pair' && request.code === fresh)
      return { ok: true, reply: { ok, open: true, worker: workers.get(machine.name), slots: 1, hobkin: '0.4.4', capabilities: machine.name === 'studio' ? ['durable-chat-v1'] : [] } }
    },
  }
  const updated: string[] = []
  const host = poolHandlers(() => home, { live: true, real: true, link, update: async (_root, name) => { updated.push(name); return { name } } })
  expect(await runHostCommand(host, 'pool.pair', { name: 'studio', destination: 'worker@studio', code: fresh })).toEqual({ ok: true, value: { name: 'studio' } })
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
    await view.change(() => {})
    expect(calls).toEqual(['pool.destinations'])
    expect(view.container.textContent).toContain('worker@studio · Online · Ready')
    await view.change(() => fields.get('address')!.onChange({ target: { value: 'worker@mini' } }))
    await click('Add machine')
    expect(calls).toEqual(['pool.destinations', 'pool.pair', 'pool.destinations'])
    expect(fields.get('address')?.value).toBe('')
    expect(listMachines(home).map(machine => machine.name)).toEqual(['mini', 'studio'])
    expect(view.container.textContent).toContain('worker@mini · Online · Needs a worker update')
    // A machine whose worker can run nothing yet offers to update it, and only that one.
    await click('Update worker', find(view.container, 'LI', 'worker@mini')!)
    expect(updated).toEqual(['mini'])
    expect(calls.slice(-2)).toEqual(['pool.update', 'pool.destinations'])
    expect(find(find(view.container, 'LI', 'worker@studio')!, 'BUTTON', 'Update worker')).toBeUndefined()
    const studio = find(view.container, 'LI', 'worker@studio')!
    await click('Remove', studio)
    expect(calls).not.toContain('pool.remove')
    await click('Cancel', studio)
    expect(calls).not.toContain('pool.remove')
    expect(find(studio, 'BUTTON', 'Confirm removal')).toBeUndefined()
    await click('Remove', studio)
    await click('Confirm removal', studio)
    expect(calls.slice(-2)).toEqual(['pool.remove', 'pool.destinations'])
    expect(view.container.textContent).toContain('worker@mini')
    expect(view.container.textContent).not.toContain('worker@studio')
    expect(view.container.textContent).toContain('did not confirm unpairing')
  } finally {
    await view.unmount()
  }
})
