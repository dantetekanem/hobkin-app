import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import type { HobkinSummary, HobkinTurn } from '#shared/protocol/hobkins.ts'
import { mountView, readViews } from './view-draws.ts'

const projects = [{ slug: 'app', name: 'App', path: '/tmp/app', state: 'chosen' }, { slug: 'other', name: 'Other', path: '/tmp/other', state: 'dropped' }]
const hobkin = { id: 'a1b2c3d4', cwd: '/home/person', mode: 'autoresearch', engine: { kind: 'tier', tier: 'high' }, state: 'waiting', turns: 2, run: null } as HobkinSummary
const turns = [{ n: 1, run: 'first', asked: 'Make tests faster', status: 'completed', from: { kind: 'user' } }, { n: 2, run: 'latest', asked: 'What metric?', status: 'completed', from: { kind: 'user' }, reply: 'Median test runtime.' }] as HobkinTurn[]

test('Home experiment starts explicitly from the latest completed user turn and needs no marker', async () => {
  const calls: unknown[] = []
  readViews({ 'lib/host/client.ts': { runCommand: async (...args: unknown[]) => { calls.push(args) } } })
  const { StartExperiment } = await import('../src/features/autoresearch/StartExperiment.tsx')
  const view = await mountView(() => createElement(StartExperiment, { hobkin, turns, projects }))
  const nodes = (node: typeof view.container, tag: string): typeof view.container[] => node.tagName === tag ? [node] : node.childNodes.flatMap(child => nodes(child, tag))
  try {
    assert.match(view.container.textContent, /Start experiment/)
    const select = nodes(view.container, 'SELECT')[0]!
    assert.deepEqual(select.options.map(option => option.attributes.value), ['', 'app'])
    assert.deepEqual(calls, [])
    await view.change(() => select.choose('app'))
    await view.change(() => nodes(view.container, 'BUTTON')[0]!.click())
    assert.deepEqual(calls, [['hobkin.startExperiment', { id: hobkin.id, fromRun: 'latest', project: 'app', task: 'Make tests faster' }]])
  } finally { await view.unmount() }
})

test('a working, remote, moved, or stale Home turn does not offer Start experiment', async () => {
  const { StartExperiment } = await import('../src/features/autoresearch/StartExperiment.tsx')
  for (const unavailable of [
    { ...hobkin, state: 'working' as const },
    { ...hobkin, machine: { name: 'remote', workerId: 'remote', pairedAt: 'now', pairingId: 'pair' } },
    { ...hobkin, projectSessionTurn: 3 },
    { ...hobkin, turns: 3 },
  ]) {
    const view = await mountView(() => createElement(StartExperiment, { hobkin: unavailable, turns, projects }))
    try { assert.equal(view.container.textContent, '') } finally { await view.unmount() }
  }
})

test('native form preparation shows the exact checkout and does not start until the human control is clicked', async () => {
  const calls: unknown[][] = []
  const pin='a'.repeat(64), revision='b'.repeat(40), task='Preserve ordinary goal exactly\n'
  readViews({ 'lib/host/client.ts': { runCommand: async (...args: unknown[]) => { calls.push(args); return { cwd:'/tmp/worktree', revision, pin, worktree:'/tmp/worktree' } } } })
  const { StartExperiment } = await import('../src/features/autoresearch/StartExperiment.tsx')
  const { experimentForms } = await import('../src/features/autoresearch/experiment-window.ts')
  const view=await mountView(()=>createElement(StartExperiment,{hobkin,turns,projects}))
  const nodes = (node: typeof view.container, tag: string): typeof view.container[] => node.tagName === tag ? [node] : node.childNodes.flatMap(child => nodes(child, tag))
  try {
    const form=nodes(view.container,'DETAILS')[0]!, lens=experimentForms.get(form as unknown as HTMLElement)
    assert.ok(lens)
    await view.change(async()=>{const receipt=await lens.stage({kind:'chat-window',op:'experiment-handoff',target:`durable:${hobkin.id}`,fromRun:'latest',project:'app',task,worktree:'/tmp/worktree'},()=>true);assert.deepEqual(receipt,{fromRun:'latest',project:'app',cwd:'/tmp/worktree',revision})})
    assert.deepEqual(calls,[['hobkin.prepareExperiment',{id:hobkin.id,fromRun:'latest',project:'app',task,worktree:'/tmp/worktree'}]])
    assert.match(view.container.textContent,/Checkout to review: \/tmp\/worktree/)
    await view.change(()=>nodes(view.container,'BUTTON')[0]!.click())
    assert.deepEqual(calls[1],['hobkin.startExperiment',{id:hobkin.id,fromRun:'latest',project:'app',task,worktree:'/tmp/worktree',checkoutPin:pin}])
  } finally {await view.unmount()}
})
