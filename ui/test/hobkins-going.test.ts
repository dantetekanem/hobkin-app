import assert from 'node:assert/strict'
import { test } from 'node:test'
import { AnimatePresence } from 'motion/react'
import { createElement, useEffect } from 'react'
import { create } from 'zustand'
import { PagePresence } from '../src/features/hobkins/PagePresence.tsx'
import { useGoing } from '../src/features/hobkins/going.ts'
import { mountView } from './view-draws.ts'

/** How solid each page ends as it goes, by its name, and how often it was put on the screen. */
const ends: Record<string, number> = {}
const mounts: Record<string, number> = {}

function Page({ name }: { name: string }) {
  ends[name] = useGoing().opacity
  useEffect(() => {
    mounts[name] = (mounts[name] ?? 0) + 1
  }, [name])
  return null
}

const useOpen = create<{ screen: 'agent' | 'review' | 'home'; page: string; words: number }>(() => ({ screen: 'agent', page: 'first', words: 0 }))

/** The agent screen: a place for a page, in a place for one page or a grid of them, drawn again as its agent works. */
function AgentScreen() {
  const page = useOpen((open) => open.page)
  useOpen((open) => open.words)
  const place = createElement(PagePresence, { key: 'one', children: createElement(Page, { key: page, name: page }) })
  return createElement(PagePresence, { children: place })
}

/** The canvas: one screen, and the next in its place. */
function Canvas() {
  const screen = useOpen((open) => open.screen)
  const view = screen === 'agent' ? createElement(AgentScreen, { key: screen }) : screen === 'review' ? createElement(Page, { key: screen, name: 'beside' }) : null
  return createElement(AnimatePresence, { custom: { axis: 'x' } }, view)
}

test('a page fades under the one that takes its place, and goes whole with its screen', async () => {
  const view = await mountView(() => createElement(Canvas))
  try {
    await view.change(() => useOpen.setState({ page: 'second' }))
    assert.equal(ends.first, 0, 'the second takes the place of the first')

    await view.change(() => useOpen.setState({ screen: 'home' }))
    assert.equal(ends.second, 1, 'the second goes with its screen')
    assert.equal(ends.first, 0, 'the first goes on fading, though the screen now leaves with both')

    await view.change(() => useOpen.setState({ words: 1 }))
    assert.deepEqual(mounts, { first: 1, second: 1 }, 'no page is drawn a second time as the screen leaves')
  } finally {
    await view.unmount()
  }
})

test('a page beside another screen, where no page takes its place, goes whole with that screen', async () => {
  useOpen.setState({ screen: 'review' })
  const view = await mountView(() => createElement(Canvas))
  try {
    await view.change(() => useOpen.setState({ screen: 'home' }))
    assert.equal(ends.beside, 1)
  } finally {
    await view.unmount()
  }
})
