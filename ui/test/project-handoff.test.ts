import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { mountView, readViews } from './view-draws.ts'

const id = '01234567', fromRun = 'hobkin.01234567.1'
const project = { project: 'sample', cwd: '/work/sample', revision: 'a'.repeat(40), task: 'Check how the sample loads its configuration.' }
const worker = { name: 'studio', workerId: '281062ff-8c17-4cb1-86b6-a0c778b403b1', pairedAt: '2026-12-03T00:00:00.000Z', pairingId: 'b'.repeat(64) }
const host = { home: '/test', epoch: 1 }
const calls: [string, unknown][] = []
let remote = true
let fail = false
readViews({
  'lib/host/hooks.ts': { useHost: (pick: (state: typeof host) => unknown) => pick(host) },
  'lib/host/client.ts': { runCommand: async (name: string, args: unknown) => {
    calls.push([name, args])
    if (name === 'hobkin.projectOffer') return { ...project, ...(remote ? { machine: worker } : {}) }
    if (fail) throw Error('The project revision changed. Nothing was sent.')
    return { id, run: 'hobkin.01234567.2' }
  } },
  'lib/host/pool.ts': { usePoolVisibility: () => ({ status: 'live', snapshot: { jobs: [], machines: [{ ...worker, eligible: true, reachable: true, revoked: false, free: 1, slots: 1, capabilities: ['workspace-chat-v1', 'test-chat-v1', 'owned-subagent-v1'] }] } }) },
})
const { ProjectHandoff } = await import('../src/features/hobkins/ProjectHandoff.tsx')
type Node = Awaited<ReturnType<typeof mountView>>['container']
const rows = (root: Node, tag: string): Node[] => root.tagName === tag ? [root] : root.childNodes.flatMap(n => rows(n, tag))
const button = (root: Node, label: RegExp) => {
  const match = rows(root, 'BUTTON').find(b => label.test(b.textContent))
  if (!match) throw Error(`Missing action: ${label}`)
  return match
}

test('an external suggestion reads the offer; only confirming sends the displayed commit and permissions', async () => {
  remote = true
  fail = false
  calls.length = 0
  const view = await mountView(() => createElement(ProjectHandoff, { id, fromRun, allowChildren: false }))
  try {
    expect(calls).toEqual([['hobkin.projectOffer', { id, fromRun }]])
    expect(view.container.textContent).toContain(project.task)
    const testGrant = rows(view.container, 'INPUT')[0]!
    expect(testGrant.checked).toBe(false)
    await view.change(() => testGrant.click())
    expect(calls).toHaveLength(1)
    const copy = button(view.container, /Copy .*studio/)
    await view.change(() => { copy.click(); copy.click() })
    expect(calls).toHaveLength(2)
    expect(calls[1]).toEqual(['hobkin.projectContinue', { id, fromRun, ...project, expectedWorker: worker, testing: true }])
  } finally { await view.unmount() }
})

test('a local project stays local; a declined or stale transfer does not start a conversation', async () => {
  remote = false
  fail = true
  calls.length = 0
  const render = () => createElement(ProjectHandoff, { id, fromRun, allowChildren: true })
  const view = await mountView(render)
  try {
    await view.change(() => button(view.container, /Stay here/).click())
    expect(calls.map(([command]) => command)).toEqual(['hobkin.projectOffer'])
  } finally { await view.unmount() }
  const next = await mountView(render)
  try {
    await next.change(() => button(next.container, /Continue in sample/).click())
    expect(calls.slice(1)).toEqual([
      ['hobkin.projectOffer', { id, fromRun }],
      ['hobkin.projectContinue', { id, fromRun, ...project }],
    ])
    expect(next.container.textContent).toContain('Nothing was sent')
  } finally { await next.unmount() }
})
