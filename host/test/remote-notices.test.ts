import assert from 'node:assert/strict'
import { test } from 'node:test'
import vectors from '#shared/test/remote-e2ee-vectors.json'
import type { NoticePhone } from '#shared/remote/notices.ts'
import { RemoteIdentity, type RemoteProtectedStore } from '../src/remote/identity.ts'
import type { RemoteLease } from '../src/remote/leases.ts'
import { phoneSession, type PhoneSeat } from '../src/remote/phone.ts'
import { eventually, fixtureMac, PHONE } from './remote-relay.ts'

const here: NoticePhone = { token: 'ab'.repeat(32), environment: 'sandbox', key: '0f'.repeat(32) }
const control = { type: 'notice_register', ...here }

/** What the phone's app may do on this Mac, noting where it takes messages. */
function seat() {
  const said: unknown[] = []
  const phone: PhoneSeat = {
    read: () => undefined, rows: (rows) => [...rows], markRead: async () => {}, seen: async () => {},
    notices: async (device, where) => void said.push([device, where]),
  }
  return { phone, said }
}

/** The protected storage, which counts what is written to it. */
function storage() {
  let kept: Uint8Array | null = null, writes = 0
  const store: RemoteProtectedStore = { read: async () => kept, write: async (_key, bytes) => void ((kept = bytes.slice()), writes++) }
  return { open: () => RemoteIdentity.open({ home: '/fixture', protectedStore: store }), writes: () => writes }
}
const pin = (deviceId: string, by: 'client' | 'host') => ({
  deviceId, ed25519: vectors.pairing[`${by}_ed25519`].pub_hex, x25519: vectors.pairing[`${by}_x25519`].pub_hex, grants: ['agents_read', 'voice'],
})

test('a phone says over its session where it takes messages, when this Mac can send any', async (t) => {
  const mac = seat()
  const { phone } = await fixtureMac(t, { seat: { phone: mac.phone } })
  const session = await (await phone().call()).live()
  assert.deepEqual(session.controls.find(({ type }) => type === 'voice_grant')!.features, ['messaging-1', 'files-1', 'notices-1'])
  session.send(control)
  session.send({ type: 'notice_stop' })
  await eventually(() => mac.said.length === 2, 'both')
  assert.deepEqual(mac.said, [[PHONE, here], [PHONE, null]])
  for (const wrong of [{ token: 'ab' }, { token: 'AB'.repeat(32) }, { token: '../'.repeat(30) }, { environment: 'example.com' }, { key: 'short' }]) {
    assert.throws(() => session.send({ ...control, ...wrong }), /Invalid remote protocol data/)
  }
})

test('without the agents grant, or once its session is over, a phone registers nothing', () => {
  for (const [grants, isOver] of [[['voice', 'chat'], false], [['voice', 'agents_read'], true]] as const) {
    const mac = seat(), over = new AbortController()
    const lease = { id: 'lease', principal: { grants, deviceId: PHONE, signal: over.signal } } as unknown as RemoteLease
    const session = phoneSession({ lease, seat: mac.phone, send: () => {}, failed: () => {} })
    if (isOver) over.abort()
    for (const said of [control, { type: 'notice_stop' }]) assert.throws(() => session.take(said), /scope/)
    assert.deepEqual(mac.said, [])
  }
})

test('the Mac keeps the last phone that registered, writes only what changed, and forgets one that is revoked', async () => {
  const disk = storage(), other = 'b1f0c5a0-1c1e-4a5e-9f5b-3a0a6a1f9d11'
  const identity = await disk.open()
  await identity.pinApproved(pin(PHONE, 'client'))
  await identity.pinApproved(pin(other, 'host'))
  assert.equal(identity.noticePhone, null)

  await identity.setNoticePhone(PHONE, here)
  const written = disk.writes()
  await identity.setNoticePhone(PHONE, { ...here })
  assert.equal(disk.writes(), written)
  assert.deepEqual((await disk.open()).noticePhone, here)

  const there = { ...here, token: 'cd'.repeat(32) }
  await identity.setNoticePhone(other, there)
  await identity.setNoticePhone(PHONE, null)
  assert.deepEqual(identity.noticePhone, there, 'a phone takes back only its own word')
  await identity.dropNoticePhone(here.token)
  assert.deepEqual(identity.noticePhone, there, 'Apple gave up on another name than this one')
  await identity.dropNoticePhone(there.token)
  assert.equal(identity.noticePhone, null)

  await identity.setNoticePhone(other, there)
  await identity.revoke(other)
  assert.equal(identity.noticePhone, null)
  await assert.rejects(identity.setNoticePhone(other, there))
  await identity.setNoticePhone(PHONE, here)
  await identity.disable()
  assert.equal(identity.noticePhone, null)
  assert.equal((await disk.open()).noticePhone, null)
})
