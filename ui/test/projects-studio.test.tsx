import assert from 'node:assert/strict'
import { test } from 'node:test'
import { useState, type ComponentProps } from 'react'
import { blankProject, makeItem } from '../src/features/projects/model.ts'
import { mountView, readViews } from './view-draws.ts'

let url = 'data:image/jpeg;base64,YWJj'
readViews({
  'components/ui/button.tsx': { Button: ({ variant: _v, size: _s, ...props }: ComponentProps<'button'> & { variant?: string; size?: string }) => <button {...props} /> },
  'features/viewer/use-file.ts': { useFile: () => ({ status: 'loading' }) },
  'features/viewer/shown-file.ts': { loadShown: async () => ({ kind: 'picture', url }), whenNearView: (_box: Element, seen: () => void) => { seen(); return () => {} } },
})
const { Studio } = await import('../src/features/projects/Studio.tsx')
const first = makeItem('first', 'Note', { title: 'The path', body: 'Outside', path: '' }, 1)
const last = makeItem('last', 'Note', { title: 'The turn', body: 'Inside', path: '' }, 2)
const story = { ...blankProject('a', 'Demo', '/Film', ''), items: [first, last], board: ['first', 'last'] }

test('reviewing a picture binds to the displayed bytes; reopening a replacement requires a fresh take', async () => {
  const art = makeItem('image', 'Art', { title: 'First', path: 'image.jpg', body: '' }, 1)
  let project = { ...story, items: [art], board: [art.id] }
  const open = () => mountView(() => {
    const [p, save] = useState(project)
    return <Studio project={p} item={p.items[0]!} sequence={p.board} onSelect={() => {}}
      onSave={next => { project = next; save(next) }} onEdit={() => {}} onHistory={() => {}} onHandoff={() => {}} />
  }, true)
  const original = await open()
  try {
    await original.change(() => original.container.querySelector('button[aria-label="Keep"]')!.click())
    assert.ok(project.items[0]?.stamp)
    assert.equal(project.items[0]?.decision, 'keep')
  } finally { await original.unmount() }
  url = 'data:image/jpeg;base64,eHl6'
  const changed = await open()
  try {
    assert.equal(changed.container.querySelector('button[aria-label="Keep"]'), null)
    const take = changed.container.querySelectorAll('button').find(b => b.textContent === 'Start a new take')
    assert.ok(take)
    await changed.change(() => take.click())
    assert.equal(project.items[0]?.decision, 'open')
    assert.equal(project.items[0]?.previous[0]?.decision, 'keep')
  } finally { await changed.unmount() }
})

test('navigating, reviewing and moving frames preserves the selected take and its decision', async () => {
  let project = story
  function Story() {
    const [p, save] = useState(story)
    const [id, select] = useState(first.id)
    return <Studio project={p} item={p.items.find(i => i.id === id)!} sequence={p.board} onSelect={select}
      onSave={next => { project = next; save(next) }} onEdit={() => {}} onHistory={() => {}} onHandoff={() => {}} />
  }
  const page = await mountView(() => <Story />, true)
  const click = async (label: string) => {
    const button = page.container.querySelector(`button[aria-label="${label}"]`)
    assert.ok(button, label)
    await page.change(() => button.click())
  }
  try {
    await click('Next frame')
    await click('Needs work')
    assert.deepEqual(project.items.map(i => i.decision), ['open', 'revise'])
    await click('Move earlier')
    assert.deepEqual(project.board, ['last', 'first'])
    await click('Keep')
    assert.deepEqual(project.items.map(i => i.decision), ['open', 'keep'])
    await click('Next frame')
    await click('Keep')
    assert.deepEqual(project.items.map(i => i.decision), ['keep', 'keep'])
    await click('Take off storyboard')
    assert.deepEqual(project.board, ['last'])
    assert.deepEqual(project.items.map(i => i.id), ['first', 'last'])
  } finally { await page.unmount() }
})
