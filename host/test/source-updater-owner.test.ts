import assert from 'node:assert/strict'
import { test } from 'node:test'
import { SourceUpdaterRecord } from '../src/source-updater-owner.ts'
import type { HobkinSummary, HobkinConversation } from '#shared/protocol/hobkins.ts'

const row = { id: '01234567', title: 'Update hobkin to 1.0.0', cwd: '/copy', createdAt: '2026-12-03T00:00:00Z', state: 'working', run: 'first' } as HobkinSummary
const birth = { id: row.id, run: row.run, createdAt: row.createdAt }
const begin = (created: (proof: typeof birth) => void) => { created(birth); return { id: row.id, run: row.run } }
const conversation = { hobkin: row, turns: [{ n: 1, run: 'first', from: { kind: 'user' } }] } as HobkinConversation

test('the canonical user-start result is the only source of updater proof; replacement cannot adopt', async () => {
  let checkout = 'copy inode'
  let seat = { home: '/home', epoch: 'native1' }
  const record = new SourceUpdaterRecord('/copy', path => path === '/copy' ? checkout : null)
  let starts = 0
  assert.equal(record.current(seat, [row]), null)
  await record.start(() => seat, async created => (++starts, begin(created)), async () => conversation)
  const proof = { home: seat.home, epoch: seat.epoch, id: row.id, createdAt: row.createdAt }
  assert.deepEqual(record.current(seat, [row]), proof)
  assert.deepEqual(record.current(seat, [{ ...row, title: 'renamed', state: 'waiting', run: null }]), proof)
  assert.equal(record.current(seat, [{ ...row, createdAt: '2026-12-04T00:00:00Z' }]), null)
  assert.equal(record.current(seat, [row]), null, 'an old row may not resurrect lost proof')
  assert.equal(starts, 1)
  await record.start(() => seat, begin, async () => conversation)
  const old = seat
  seat = { ...seat, epoch: 'native2' }
  assert.equal(record.current(seat, [row]), null)
  assert.equal(record.current(old, [row]), null)
  await record.start(() => seat, begin, async () => conversation)
  checkout = 'replaced checkout'
  assert.equal(record.current(seat, [row]), null)
})

test('failed or ambiguous attestation and ended rows fail closed', async () => {
  const seat = { home: '/home', epoch: 'native1' }
  const record = new SourceUpdaterRecord('/copy', () => 'checkout')
  const receipt = { id: row.id, run: row.run }
  assert.deepEqual(await record.start(() => seat, begin, async () => ({ ...conversation, turns: [] })), receipt)
  assert.equal(record.current(seat, [row]), null)
  await record.start(() => seat, begin, () => conversation)
  assert.equal(record.current(seat, []), null)
  assert.equal(record.current(seat, [row]), null)
})

test('creation proof must precede the reread, even if a replacement reused the same first run', async () => {
  const seat = { home: '/home', epoch: 'native1' }
  const record = new SourceUpdaterRecord('/copy', () => 'checkout')
  const replacement = { ...row, createdAt: '2026-12-04T00:00:00Z' }
  let current = conversation
  const result = await record.start(() => seat, created => {
    const receipt = begin(created)
    current = { ...conversation, hobkin: replacement }
    return receipt
  }, () => current)
  assert.deepEqual(result, { id: row.id, run: row.run })
  assert.equal(record.current(seat, [replacement]), null)
  assert.equal(record.current(seat, [row]), null)
  await record.start(() => seat, begin, () => conversation)
  assert.ok(record.current(seat, [row]))
  // Older runtimes still launch normally, but do not establish recovery custody.
  assert.deepEqual(await record.start(() => seat, () => result, () => conversation), result)
  assert.equal(record.current(seat, [row]), null)
  for (const wrong of [{ ...birth, id: 'fedcba98' }, { ...birth, run: 'second' }, { ...birth, createdAt: '' }]) {
    await record.start(() => seat, created => { created(wrong); return result }, () => conversation)
    assert.equal(record.current(seat, [row]), null)
  }
  await record.start(() => seat, created => { created(birth); return begin(created) }, () => conversation)
  assert.equal(record.current(seat, [row]), null, 'ambiguous creation evidence is not authoritative')
})
