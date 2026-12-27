import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, useState, type ReactNode } from 'react'
import type { QueueRow, RunGuide } from '#shared/protocol/work.ts'
import { mountView, passing, readViews } from './view-draws.ts'

let home = 'one'
let send: (name: string) => Promise<unknown>
const row: QueueRow = { key: 'item', kind: 'item', slug: 'target', project: 'Target', item: '1', title: 'Repair switch',
  grade: 'P1', why: null, waiting: null, skipped: false, picked: false, tokens: null }
readViews({
  'app/still.ts': { useStill: () => true },
  'app/running-agents.ts': { runningAgents: () => [] },
  'features/settings/store.ts': { useSettings: () => 0 },
  'features/work/review-list-follow.ts': { followReviewList: () => null, reviewListOwner: () => '' },
  'features/work/store.ts': { useWorkUi: () => undefined },
  'lib/host/index.ts': { runCommand: (name: string) => send(name), useHost: (select: (state: unknown) => unknown) => select({ home, epoch: 1 }),
    useHasHost: () => true, useListHostKept: () => [] },
  '@base-ui/react/dialog': { Dialog: { Root: passing, Portal: passing, Backdrop: () => null, Popup: passing, Close: passing, Title: passing, Description: passing } },
  'components/ui/button.tsx': { Button: ({ children, onClick, disabled }: { children: ReactNode; onClick: () => void; disabled?: boolean }) =>
    createElement('button', { disabled, onClick }, children) },
  'components/ui/kbd.tsx': { Kbd: passing },
  'features/work/Queue.tsx': { QueueColumns: () => null, QueuedCount: () => null, QueueRowCard: ({ row }: { row: QueueRow }) => row.title },
  'features/chat/use-now.ts': { useNow: () => 0 },
  'features/project/parts.tsx': { Block: ({ children, aside }: { children: ReactNode; aside: ReactNode }) => createElement('section', null, aside, children) },
  'features/reports/ReportMarkdown.tsx': { ReportMarkdown: ({ text }: { text: string }) => text },
})
const { QueueSheet } = await import('../src/features/work/QueueSheet.tsx')
const { useRunGuide } = await import('../src/features/project/use-project.ts')
const { RunGuideBlock } = await import('../src/features/project/RunGuide.tsx')

test('a project absent from the queue preview is not empty until a full read succeeds', async () => {
  const first = Promise.withResolvers<unknown>()
  let calls = 0
  send = async name => {
    assert.equal(name, 'work.queue.all')
    return ++calls === 1 ? first.promise : { rows: [row], queued: 1 }
  }
  const work = { queue: [{ ...row, slug: 'other' }], queued: 70, projects: [] }
  const view = await mountView(() => createElement(QueueSheet, { open: true, work, only: { slug: 'target', name: 'Target' }, live: true, onClose() {} }))
  try {
    assert.doesNotMatch(view.container.textContent, /Nothing is queued/)
    assert.match(view.container.textContent, /Loading/)
    await view.change(() => first.reject(Error('disconnected')))
    assert.doesNotMatch(view.container.textContent, /Nothing is queued/)
    assert.match(view.container.textContent, /preview/i)
    await view.change(() => view.container.querySelectorAll('button').find(b => b.textContent === 'Retry')!.click())
    assert.match(view.container.textContent, /Repair switch/)
    assert.equal(calls, 2)
  } finally { await view.unmount() }
})

test('a failed guide refresh keeps the old text and Retry read never queues another job', async () => {
  const guide: RunGuide = { slug: 'target', text: 'Original instructions', writtenAt: null, sources: [], commit: null, lastRun: null, pending: null, refused: null }
  const calls: string[] = []
  let reads = 0
  send = async name => {
    calls.push(name)
    if (name === 'work.guide.write') return { message: 'Queued' }
    if (++reads === 2) throw Error('Read failed')
    return { ...guide, ...(reads === 1 ? {} : { text: 'New instructions' }) }
  }
  let refresh!: () => void
  const view = await mountView(() => {
    const [, draw] = useState(0)
    refresh = () => draw(n => n + 1)
    return createElement(RunGuideBlock, useRunGuide(true, 'target', true))
  })
  try {
    assert.match(view.container.textContent, /Original instructions/)
    await view.change(() => view.container.querySelector('button')!.click())
    assert.match(view.container.textContent, /Original instructions/)
    assert.match(view.container.textContent, /last|previous/i)
    assert.equal(view.container.querySelector('button')?.textContent, 'Retry read')
    await view.change(() => view.container.querySelector('button')!.click())
    assert.match(view.container.textContent, /New instructions/)
    assert.deepEqual(calls, ['work.guide.read', 'work.guide.write', 'work.guide.read', 'work.guide.read'])
    home = 'two'
    send = async () => { throw Error('Offline') }
    await view.change(refresh)
    assert.doesNotMatch(view.container.textContent, /New instructions/)
    assert.match(view.container.textContent, /Retry read/)
  } finally { home = 'one'; await view.unmount() }
})

test('returning after an interrupted write does not inherit a stuck button or a late receipt', async () => {
  const pending = Promise.withResolvers<unknown>()
  let refresh!: () => void
  send = async name => name === 'work.guide.write' ? pending.promise : { slug: 'target', text: 'Guide', sources: [], pending: null }
  const view = await mountView(() => {
    const [, draw] = useState(0)
    refresh = () => draw(n => n + 1)
    return createElement(RunGuideBlock, useRunGuide(true, 'target', true))
  })
  try {
    await view.change(() => view.container.querySelector('button')!.click())
    home = 'two'
    await view.change(refresh)
    home = 'one'
    await view.change(refresh)
    await view.change(() => pending.resolve({ message: 'Old receipt' }))
    assert.doesNotMatch(view.container.textContent, /Old receipt/)
    assert.equal(view.container.querySelector('button')!.disabled, false)
  } finally { home = 'one'; await view.unmount() }
})

test('a late empty response from the last host cannot replace the current queue', async () => {
  const old = Promise.withResolvers<unknown>()
  const next = Promise.withResolvers<unknown>()
  let calls = 0
  send = async () => ++calls === 1 ? old.promise : next.promise
  let refresh!: () => void
  const work = { queue: [], queued: 0, projects: [] }
  const view = await mountView(() => {
    const [, draw] = useState(0)
    refresh = () => draw(n => n + 1)
    return createElement(QueueSheet, { open: true, work, only: null, live: true, onClose() {} })
  })
  try {
    home = 'two'
    await view.change(refresh)
    await view.change(() => next.resolve({ rows: [row], queued: 1 }))
    await view.change(() => old.resolve({ rows: [], queued: 0 }))
    assert.match(view.container.textContent, /Repair switch/)
    assert.doesNotMatch(view.container.textContent, /Nothing is queued/)
    assert.equal(calls, 2)
  } finally { home = 'one'; await view.unmount() }
})
