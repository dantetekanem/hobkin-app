import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { ComponentProps } from 'react'
import type { Gloss } from '#shared/protocol/replies.ts'
import { mountView, passing, readViews } from './view-draws.ts'

const requests: unknown[] = []
readViews({
  'components/ui/popover.tsx': {
    Popover: passing,
    PopoverTrigger: ({ children, onClick }: ComponentProps<'span'>) => <span onClick={onClick}>{children}</span>,
    PopoverContent: () => null,
  },
  'lib/host/client.ts': { runCommand: async (...args: unknown[]) => { requests.push(args); return { audio: 'AA==' } } },
})
const { GlossWord } = await import('../src/features/chat/GlossWord.tsx')

test('clicking a swapped phrase plays its shown words directly, but corrections and silent phrases do not speak on click', async () => {
  let starts = 0
  let stops = 0
  const original = globalThis.AudioContext
  class TestAudio {
    async resume() {}
    async decodeAudioData() { return {} }
    createBufferSource() { return { connect() {}, start() { starts++ } } }
    async close() { stops++ }
  }
  const phrase: Gloss = { kind: 'gloss', by: 'french', from: 'French', text: 'the snow', shown: 'la neige', note: 'the snow', lang: 'fr-CA', say: true }
  Reflect.set(globalThis, 'AudioContext', TestAudio)
  const view = await mountView(() => <>
    <GlossWord gloss={phrase}>{phrase.shown}</GlossWord>
    <GlossWord gloss={{ ...phrase, kind: 'fix' }}>{phrase.text}</GlossWord>
    <GlossWord gloss={{ ...phrase, say: false }}>{phrase.shown}</GlossWord>
  </>)
  try {
    const [spoken, fix, silent] = view.container.childNodes
    await view.change(() => { fix!.click(); silent!.click() })
    assert.equal(requests.length, 0)
    await view.change(() => spoken!.click())
    assert.deepEqual(requests, [['replies.say', { by: 'french', text: 'la neige', lang: 'fr-CA' }]])
    assert.equal(starts, 1)
    await view.change(() => spoken!.click())
    assert.equal(stops, 1)
    assert.equal(starts, 1)
  } finally {
    await view.unmount()
    if (original) globalThis.AudioContext = original
    else Reflect.deleteProperty(globalThis, 'AudioContext')
  }
})
