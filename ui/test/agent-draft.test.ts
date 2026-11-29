import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement, useState } from 'react'
import { useAgentDraft } from '../src/features/work/use-agent-draft.ts'
import { mountCounting } from './render-count.ts'

test('switching agent boxes keeps their unsent text separate until each is cleared', async () => {
  let open!: (id: string) => void
  let draft!: ReturnType<typeof useAgentDraft>
  function Box({ id }: { id: string }) {
    draft = useAgentDraft(id)
    return null
  }
  function Screen() {
    const [id, select] = useState('hobkin:a')
    open = select
    return createElement(Box, { id, key: id })
  }
  const screen = await mountCounting(() => createElement(Screen))
  try {
    const write = (text: string) => screen.change(() => draft[1](text))
    const visit = (id: string) => screen.change(() => open(id))
    await write('  unfinished\nsecond line  ')
    await visit('run-b')
    assert.equal(draft[0], '')
    await write('different draft')
    await visit('hobkin:a')
    assert.equal(draft[0], '  unfinished\nsecond line  ')
    await write('')
    await visit('run-b')
    assert.equal(draft[0], 'different draft')
    await visit('hobkin:a')
    assert.equal(draft[0], '')
  } finally {
    await screen.unmount()
  }
})
