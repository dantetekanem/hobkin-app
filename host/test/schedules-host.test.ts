import assert from 'node:assert/strict'
import { test } from 'node:test'
import { afterTest, Client, hostFor } from './support.ts'

test("the window gets the runtime's schedules in the snapshot, and the host answers its commands", async (t) => {
  const host = await hostFor(t)
  const window = await Client.connect(host)
  afterTest(t, () => window.close())

  const view = await window.until((seen) => Array.isArray(seen.snapshot.agentSchedules), 'the schedules in the snapshot')
  assert.deepEqual(view.snapshot.agentSchedules, [], 'a home where no agent has made one has none')

  // The host's list has no such schedule, so the runtime is not asked.
  const cancelled = await window.command('schedule.cancel', { id: 'abcd1234' })
  assert.deepEqual(cancelled, { type: 'result', id: cancelled.id, ok: false, error: { code: 'unavailable', message: 'hobkin has no such schedule, so nothing changed.' } })

  // hobkin's own application answers the runs of the main chat's schedules, which are none yet.
  const runs = await window.command('schedule.runs', { kind: 'main' })
  assert.deepEqual(runs, { type: 'result', id: runs.id, ok: true, value: { schedules: [] } })

  // Running /clear publishes chatClearedAt even when no messages were visible, and persists it for restarts.
  const beforeClear = Date.now()
  await window.run('slash.run', { name: '/clear' })
  const cleared = await window.until(
    (seen) => typeof seen.snapshot.chatClearedAt === 'number' && seen.snapshot.chatClearedAt >= beforeClear,
    'chatClearedAt published after /clear',
  )
  assert.equal(typeof cleared.snapshot.chatClearedAt, 'number')
})
