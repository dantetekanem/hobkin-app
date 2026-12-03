import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { MessageList } from '../src/features/chat/MessageList.tsx'
import type { DayGroup, MessageEntry } from '../src/features/chat/conversation.ts'
const { stepsOf } = await import('../src/features/agent-activity/steps.ts')
const { StepItem } = await import('../src/features/agent-activity/StepView.tsx')
const { useSettings } = await import('../src/features/settings/store.ts')
// React's server renderer reads Zustand's initial (server) snapshot, not the live window store.
const snapshot = useSettings.getInitialState()
afterEach(() => { snapshot.messageReveal = 'natural' })
const render = (entries: ActivityEntry[]) => stepsOf(entries).map(step => renderToStaticMarkup(createElement(StepItem, { step, ended: false, timeOf: () => undefined }))).join('')

for (const mode of ['natural', 'blocks'] as const) {
  test(`${mode}: tools first appear folded when they finish`, () => {
    snapshot.messageReveal = mode
    const command = 'bash ' + 'x'.repeat(250) + ' PAYLOAD_END'
    const shell: ActivityEntry = { id: 'tool:s', kind: 'tool', name: 'bash', state: 'running', input: JSON.stringify({ command }), output: 'OUTPUT_BODY' }
    const edit: ActivityEntry = { id: 'tool:e', kind: 'tool', name: 'edit', state: 'running', input: JSON.stringify({ path: 'x.ts', edits: [{ oldText: 'before', newText: 'EDIT_BODY' }] }) }
    assert.equal(render([shell, edit]), '')
    const ran = render([{ ...shell, state: 'completed' }])
    assert.match(ran, /aria-expanded="false"/)
    assert.doesNotMatch(ran, /PAYLOAD_END|OUTPUT_BODY/)
    const edited = render([{ ...edit, state: 'completed' }])
    assert.match(edited, /x\.ts/)
    assert.match(edited, /aria-expanded="false"/)
    assert.doesNotMatch(edited, /EDIT_BODY/)
  })
  test(`${mode}: the durable special reply renderer waits for text completion`, () => {
    snapshot.messageReveal = mode
    const entry: ActivityEntry = { id: 'a', kind: 'assistant', text: 'A special reply', state: 'running' }
    const unrelated: ActivityEntry = { id: 'b', kind: 'tool', name: 'read', state: 'completed' }
    const draw = (entries: ActivityEntry[]) => stepsOf(entries).map(step => renderToStaticMarkup(createElement(StepItem, {
      step, ended: false, timeOf: () => undefined, renderSays: () => 'SPECIAL_CARD',
    }))).join('')
    assert.doesNotMatch(draw([entry, unrelated]), /SPECIAL_CARD/)
    assert.match(draw([{ ...entry, state: 'completed' }, unrelated]), /SPECIAL_CARD/)
  })
  test(`${mode}: main chat renders the live reply, then its complete final sentence`, () => {
    snapshot.messageReveal = mode
    const entry: MessageEntry = { kind: 'message', role: 'assistant', key: 'live:0', at: null, text: 'First.\n\nSecond word ', state: 'writing' }
    const days: DayGroup[] = [{ key: 'today', label: 'Today', entries: [entry] }]
    const scroll = { pinned: true, scroller: { current: null }, content: { current: null }, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }
    const draw = () => renderToStaticMarkup(createElement(MessageList, { days, epoch: 1, scroll, empty: '' }))
    assert.match(draw(), /First\./)
    if (mode !== 'natural') assert.doesNotMatch(draw(), /Second word/)
    delete entry.state
    assert.match(draw(), /Second word/)
  })
  test(`${mode}: shared agent transcript respects chunk boundaries and flushes on text end`, () => {
    snapshot.messageReveal = mode
    const entry = { id: 'a', kind: 'assistant' as const, text: 'First paragraph.\n\nSecond word' }
    const live = render([entry])
    assert.match(live, /First paragraph/)
    assert.equal(live.includes('Second word'), mode === 'natural')
    assert.match(render([{ ...entry, state: 'completed' }]), /Second word/)
  })
}
