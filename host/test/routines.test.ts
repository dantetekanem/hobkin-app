import assert from 'node:assert/strict'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { test, type TestContext } from 'node:test'
import { afterTest, Client, hostFor, temporaryDirectory, type View } from './support.ts'

/** A temporary home with one routine, off, so nothing runs by itself. The scripted runner runs nothing real. */
async function hostWithRoutine(t: TestContext) {
  const root = join(temporaryDirectory(t), 'home')
  const file = join(root, 'routines', 'daily', 'recap.md')
  mkdirSync(join(root, 'routines', 'daily'), { recursive: true })
  const metadata = { id: 'recap', title: 'Morning recap', at: '09:00', timezone: 'UTC', enabled: false, harness: 'pi', effort: 'medium', cwd: root, context: [] }
  writeFileSync(file, `---\n${JSON.stringify(metadata)}\n---\nSay good morning.\n`)

  const client = await Client.connect(await hostFor(t, { root }))
  afterTest(t, () => client.close())
  await client.until((view) => recap(view), 'the routine in the snapshot')
  return { client, file }
}

type Schedule = { id: string; enabled: boolean; expectedDefinition?: string; at?: unknown; window?: unknown }
const recap = (view: View) => (view.snapshot.schedules as Schedule[] | undefined)?.find(({ id }) => id === 'recap')

test("a routine's switch and times change its file through hobkin, and the snapshot has it before the answer", async (t) => {
  const { client, file } = await hostWithRoutine(t)

  const previousDefinition = recap(client.view)?.expectedDefinition
  assert.match(previousDefinition ?? '', /^[a-f0-9]{64}$/)
  const saved = await client.run('routine.enable', { id: 'recap', enabled: true })
  assert.equal(recap(client.view)?.enabled, true)
  assert.deepEqual(saved, {ok:true,previousDefinition,definition:recap(client.view)?.expectedDefinition,enabled:true})
  assert.notEqual(recap(client.view)?.expectedDefinition,previousDefinition)
  assert.deepEqual(await client.run('routine.enable', { id: 'recap', enabled: true }), {ok:true})

  const window = { start: '08:00', end: '12:00', everyMinutes: 60 }
  assert.deepEqual(await client.run('routine.times', { id: 'recap', window }), { ok: true })
  assert.deepEqual(recap(client.view)?.window, window)
  assert.equal(recap(client.view)?.at, undefined)
  assert.ok(readFileSync(file, 'utf8').endsWith('---\nSay good morning.\n'), 'the rest of the file stays')

  // What hobkin would not load is refused in its words, and nothing changes.
  const refused = await client.command('routine.times', { id: 'recap', window: { ...window, everyMinutes: 1 } })
  assert.equal(refused.ok ? null : refused.error.message, 'window may contain at most 48 checks per day')
  assert.deepEqual(recap(client.view)?.window, window)
  assert.equal((await client.command('routine.times', { id: 'recap', at: '09:00', window })).ok, false)
})

test('annual occasions save through the host, preserve distinct calendar slots and reject stale drafts', async t => {
  const root = join(temporaryDirectory(t), 'home')
  const dir = join(root, 'routines/annual')
  mkdirSync(dir, { recursive: true })
  const date = new Date(Date.now() + 4 * 86400000).toISOString().slice(5, 10)
  const scheduledSince = new Date().toISOString()
  const event = { id: 'one', label: 'First gift', date, daysBefore: 1 }
  const metadata = { id: 'gifts', title: 'Gifts', enabled: true, at: '09:00', timezone: 'UTC', enabledAt: scheduledSince,
    events: [{ ...event, scheduledSince }], harness: 'pi', effort: 'medium', cwd: root, context: [] }
  const file = join(dir, 'gifts.md')
  writeFileSync(file, `---\n${JSON.stringify(metadata)}\n---\nRemind me.\n`)
  const client = await Client.connect(await hostFor(t, { root }))
  afterTest(t, () => client.close())
  type Row = { id: string; expectedDefinition: string; nextRun: { calendar: { id: string; scheduledAt: string; occasion: { label: string } }[] } }
  const row = (view: View) => (view.snapshot.schedules as Row[] | undefined)?.find(item => item.id === 'gifts')
  await client.until(view => !!row(view), 'annual routine in snapshot')
  const edit = { id: 'gifts', expectedDefinition: row(client.view)!.expectedDefinition, at: '10:00', events: [event, { ...event, id: 'two', label: 'Second gift' }] }
  assert.deepEqual(await client.run('routine.events', edit), { ok: true })
  const slots = row(client.view)!.nextRun.calendar
  assert.deepEqual(slots.map(slot => slot.occasion.label), ['First gift', 'Second gift'])
  assert.notEqual(slots[0]!.id, slots[1]!.id)
  assert.equal(slots[0]!.scheduledAt, slots[1]!.scheduledAt)
  assert.equal((await client.command('routine.events', edit)).ok, false)
  assert.deepEqual(await client.run('routine.events', { ...edit, expectedDefinition: row(client.view)!.expectedDefinition, events: [edit.events[1]] }), { ok: true })
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8').split('---')[1]!).events.map((e: { id: string }) => e.id), ['two'])
})

test('Run now starts a routine once through hobkin, even while it is off, and an unknown one is refused', async (t) => {
  const { client } = await hostWithRoutine(t)

  const pinned=recap(client.view)?.expectedDefinition
  const { run,definition,admission } = await client.run<{run:string;definition?:string;admission?:string}>('routine.run', { id: 'recap' })
  assert.match(run, /^once:[0-9a-f]{64}$/)
  assert.match(pinned??'',/^[0-9a-f]{64}$/)
  assert.equal(definition,pinned)
  assert.equal(admission,'running')
  await client.until((view) => (view.snapshot.runs as { id: string }[] | undefined)?.some(({ id }) => id === run), 'the run in the snapshot')
  assert.equal(recap(client.view)?.enabled, false, 'running it changed no setting')

  const unknown = await client.command('routine.run', { id: 'missing' })
  assert.equal(unknown.ok ? null : unknown.error.message, 'Unknown exact native routine ID; list candidates first.')
})
