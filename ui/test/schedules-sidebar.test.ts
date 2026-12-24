import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { AgentSchedule } from '#shared/protocol/schedules.ts'
import { ScheduleLineView } from '../src/features/schedules/ScheduleLine.tsx'
import { useScheduleList } from '../src/features/schedules/use-schedules.ts'

const liveSchedule: AgentSchedule = {
  id: 'live-1',
  owner: { kind: 'main' },
  ownerTitle: 'hobkin',
  name: 'Reopen Change Review Lab',
  does: 'wake',
  note: 'Restart the two paused agents.',
  state: 'waiting',
  nextAt: new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString(),
}

const endedDone: AgentSchedule = {
  id: 'ended-1',
  owner: { kind: 'main' },
  ownerTitle: 'hobkin',
  name: 'Verify Hushlings House',
  does: 'wake',
  note: 'Already woke once.',
  state: 'done',
  last: { at: new Date(Date.now() - 25 * 60 * 1000).toISOString(), outcome: 'passed', woke: true },
}

const endedExpired: AgentSchedule = {
  id: 'ended-2',
  owner: { kind: 'main' },
  ownerTitle: 'hobkin',
  name: 'Expired Quota Check',
  does: 'shell',
  command: 'echo ok',
  state: 'expired',
  last: { at: new Date(Date.now() - 34 * 60 * 1000).toISOString(), outcome: 'passed', exitCode: 0, woke: false },
}

const render = (schedules: readonly AgentSchedule[], open: string | null) => {
  const initial = useScheduleList.getInitialState()
  const prevOpen = initial.open
  useScheduleList.setState({ open })
  initial.open = open
  try {
    return renderToStaticMarkup(
      createElement(ScheduleLineView, {
        schedules,
        place: { kind: 'main' },
        inRow: { width: 320 },
      }),
    )
  } finally {
    initial.open = prevOpen
    useScheduleList.setState({ open: null })
  }
}

test('the sidebar schedule dropdown hides completely when only ended schedules exist', () => {
  assert.equal(render([endedDone, endedExpired], 'main'), '')
  assert.equal(render([endedDone, endedExpired], null), '')
})

test('the sidebar schedule dropdown opens downward and shows only active schedules without ended rows or counts', () => {
  const html = render([liveSchedule, endedDone, endedExpired], 'main')
  assert.match(html, /Reopen Change Review Lab/)
  assert.match(html, /1 live/)
  assert.match(html, /top-full/)
  assert.doesNotMatch(html, /bottom-full/)
  assert.doesNotMatch(html, /ended/i)
  assert.doesNotMatch(html, /Ended lately/)
  assert.doesNotMatch(html, /Verify Hushlings House/)
  assert.doesNotMatch(html, /Expired Quota Check/)
})
