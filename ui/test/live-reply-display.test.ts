import assert from 'node:assert/strict'
import { afterEach, test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ActivityEntry } from '#shared/protocol/activity.ts'
import { MessageList } from '../src/features/chat/MessageList.tsx'
import type { DayGroup, MessageEntry, NoticeEntry } from '../src/features/chat/conversation.ts'
const { stepsOf } = await import('../src/features/agent-activity/steps.ts')
const { StepItem } = await import('../src/features/agent-activity/StepView.tsx')
const { useSettings } = await import('../src/features/settings/store.ts')
// React's server renderer reads Zustand's initial (server) snapshot, not the live window store.
const snapshot = useSettings.getInitialState()
afterEach(() => { snapshot.messageReveal = 'natural' })
const render = (entries: ActivityEntry[]) => stepsOf(entries).map(step => renderToStaticMarkup(createElement(StepItem, { step, ended: false, timeOf: () => undefined }))).join('')

for (const mode of ['natural', 'blocks'] as const) {
  test(`${mode}: tools appear folded the moment they start, and stay folded when they finish`, () => {
    snapshot.messageReveal = mode
    const command = 'bash ' + 'x'.repeat(250) + ' PAYLOAD_END'
    const shell: ActivityEntry = { id: 'tool:s', kind: 'tool', name: 'bash', state: 'running', input: JSON.stringify({ command }), output: 'OUTPUT_BODY' }
    const edit: ActivityEntry = { id: 'tool:e', kind: 'tool', name: 'edit', state: 'running', input: JSON.stringify({ path: 'x.ts', edits: [{ oldText: 'before', newText: 'EDIT_BODY' }] }) }
    const running = render([shell])
    assert.match(running, /bash x/)
    assert.match(running, /aria-expanded="false"/)
    assert.doesNotMatch(running, /PAYLOAD_END|OUTPUT_BODY/)
    const editing = render([edit])
    assert.match(editing, />Edit</)
    assert.match(editing, /x\.ts/)
    assert.match(editing, /aria-expanded="false"/)
    assert.doesNotMatch(editing, /EDIT_BODY/)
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
  test(`${mode}: an agent's words show whole lines and words as they come, and all of them once they end`, () => {
    snapshot.messageReveal = mode
    const entry = { id: 'a', kind: 'assistant' as const, text: 'First paragraph.\n\nSecond wo' }
    const live = render([entry])
    assert.match(live, /First paragraph/)
    assert.doesNotMatch(live, /Second wo/, 'a word still being written never shows')
    assert.match(render([{ ...entry, state: 'completed' }]), /Second wo/)
  })
  test(`${mode}: an agent page never shows Markdown marks before they close`, () => {
    snapshot.messageReveal = mode
    const live = render([{ id: 'a', kind: 'assistant' as const, text: 'Ship on **Friday after' }])
    assert.doesNotMatch(live, /\*\*|Friday/)
  })
}

test('a merged ready notice keeps its original row but labels its review button differently', () => {
  const entry: NoticeEntry = { kind: 'notice', key: 'notice:client:review-ready:a', at: null, text: 'A review is ready.', tone: 'useful', count: 1, review: 'change:a' }
  const scroll = { pinned: true, scroller: { current: null }, content: { current: null }, jumpToLatest() {}, stick() {}, scrollByPage() {}, onScroll() {} }
  const draw = (row: NoticeEntry) => renderToStaticMarkup(createElement(MessageList, { days: [{ key: 'today', label: 'Today', entries: [row] }], epoch: 1, scroll, empty: '' }))
  assert.match(draw(entry), />Open review<\/button>/)
  const merged = draw({ ...entry, reviewMerged: true })
  assert.match(merged, />View merged review<\/button>/)
  assert.doesNotMatch(merged, />Open review<\/button>/)
})
