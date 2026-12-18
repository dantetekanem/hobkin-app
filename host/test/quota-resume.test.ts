import assert from 'node:assert/strict'
import { test } from 'node:test'
import { afterTest, Client, hostFor } from './support.ts'

const warning = 'Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 7m11s.'

test('the host scheduler resumes Pi once without any renderer command at reset', async t => {
  const prompts: string[] = []
  const host = await hostFor(t, { scripted: { reply: ({ prompt }) => {
    prompts.push(prompt)
    return prompts.length === 1 ? { text: '', failure: '429: Quota reached. Resets in 1s.' } : { text: 'Resumed safely.', chunkMs: 0 }
  } } })
  const client = await Client.connect(host)
  afterTest(t, () => client.close())
  await client.live()
  await client.run('conversation.send', { text: 'Check the saved receipt.' })
  const waiting = await client.until(v => v.snapshot.quotaWaits?.[0]?.status === 'waiting', 'the real scheduler to observe the failed Pi turn')
  const deadline = waiting.snapshot.quotaWaits?.[0]?.resetAt
  const view = await client.until(v => !v.snapshot.busy && v.messages.at(-1)?.content === 'Resumed safely.', 'the automatic continuation')
  assert.ok(deadline && Date.now() >= deadline)
  assert.equal(prompts.length, 2)
  assert.doesNotMatch(prompts[1]!, /Check the saved receipt/)
  assert.ok(view.messages.some(row => row.role === 'notice' && row.content === 'Automatic continuation after a provider limit.'))
  assert.deepEqual(view.snapshot.quotaWaits, [])
})

test('real Pi session projects one safe wait to connected windows, accepts only its exact cancel and never treats chat as a quota', async t => {
  let calls = 0
  const host = await hostFor(t, { scripted: { reply: () => ++calls === 1 ? { text: '', failure: warning } : { text: warning, chunkMs: 0 } } })
  const first = await Client.connect(host)
  afterTest(t, () => first.close())
  await first.live()
  const before = Date.now()
  const { id } = await first.run<{ id: string }>('conversation.send', { text: 'Test the timer.' })
  const failed = await first.until(v => !v.snapshot.busy && v.messages.at(-1)?.role === 'assistant', 'the scripted quota error')
  const ticket = failed.snapshot.quotaWaits?.[0]
  assert.ok(ticket?.resetAt && ticket.resetAt >= before + 431000 && ticket.resetAt <= Date.now() + 431000)
  assert.deepEqual(ticket, { id: ticket.id, conversation: 'main', run: id, status: 'waiting', resetAt: ticket.resetAt })
  const second = await Client.connect(host)
  afterTest(t, () => second.close())
  await second.live()
  await second.until(v => v.snapshot.quotaWaits?.[0]?.id === ticket.id, 'the same wait after reconnect')
  assert.deepEqual(await second.run('quota.cancel', { id: ticket.id }), { cancelled: true })
  assert.deepEqual(await first.run('quota.cancel', { id: ticket.id }), { cancelled: false })
  await first.until(v => !v.snapshot.quotaWaits?.length, 'both windows to lose the timer')
  await first.run('conversation.send', { text: warning })
  const reply = await first.until(v => !v.snapshot.busy && v.messages.at(-1)?.content === warning && v.messages.at(-1)?.role === 'assistant', 'the ordinary message')
  assert.deepEqual(reply.snapshot.quotaWaits, [])
  assert.equal(calls, 2)
})
