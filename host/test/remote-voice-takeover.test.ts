import assert from 'node:assert/strict'
import { test } from 'node:test'
import { EventEmitter } from 'node:events'
import type { RemoteLease } from '../src/remote/leases.ts'
import { eventually, fixtureMac, handshake, HOST, PHONE, type Hello } from './remote-relay.ts'

type Mac = Awaited<ReturnType<typeof fixtureMac>>

/** Every lease the Mac gave back from here on, by id. */
function releasesOf(mac: Mac): string[] {
  const { leases } = mac.bridge
  const released: string[] = []
  const release = leases.release.bind(leases)
  leases.release = (lease, reason) => {
    released.push(lease.id)
    release(lease, reason)
  }
  return released
}

/** A hello of the phone that nobody has seen, for a session of its own. */
const freshHello = async (modes = ['relay_audio']): Promise<Hello> => ({ ...(await handshake('client').initiatePQ(modes)), from_device_id: PHONE })

/** The same hello with other words in it, under the signature it had. */
function altered(hello: Hello, change: Record<string, unknown>): Hello {
  const payload = JSON.parse(Buffer.from(hello.ciphertext_b64, 'base64').toString()) as Record<string, unknown>
  return { ...hello, ciphertext_b64: Buffer.from(JSON.stringify({ ...payload, ...change })).toString('base64') }
}

/** A second epoch the phone did sign, of a session this Mac never had. */
async function strayRekey(): Promise<Hello> {
  const phone = handshake('client')
  const other = handshake('host')
  const init = { ...(await phone.initiatePQ(['relay_audio'])), from_device_id: PHONE }
  await phone.acceptAckPQ({ ...(await other.acceptInitPQ(init, 'relay_audio', ['agents_read', 'chat', 'voice'])), from_device_id: HOST })
  return { ...(await phone.initiateRekeyPQ()), from_device_id: PHONE }
}

test('a phone that comes back with a new session is granted at once, and its old session ends once', async (t) => {
  const mac = await fixtureMac(t)
  const first = await (await mac.phone().call()).live()
  const old = mac.bridge.leases.active as RemoteLease
  assert.equal(old.id, first.lease)
  let ends = 0
  old.principal.signal.addEventListener('abort', () => ends++)
  const released = releasesOf(mac)

  // The network changed: the phone starts over, and nobody told the Mac that the old session died.
  const second = await mac.phone().call()
  first.send({ type: 'lease_heartbeat', client_ts_ms: 1 }) // Still on its way while the new one opens.
  await second.live()
  assert.notEqual(second.lease, first.lease)
  assert.equal(mac.bridge.leases.active?.id, second.lease)
  assert.deepEqual(released, [first.lease])
  assert.equal(ends, 1)

  // And what arrives of the old one later changes nothing for the new one.
  const heard = first.controls.length
  first.send({ type: 'lease_heartbeat', client_ts_ms: 2 })
  first.speak(Buffer.alloc(640))
  await second.beat()
  assert.equal(mac.bridge.leases.active?.id, second.lease)
  assert.deepEqual(released, [first.lease])
  assert.equal(first.controls.length, heard)
})

test('a hello that does not hold leaves the live session as it was', async (t) => {
  const mac = await fixtureMac(t)
  const earlier = await (await mac.phone().call()).live()
  const phone = await (await mac.phone().call()).live()
  const lease = mac.bridge.leases.active
  const released = releasesOf(mac)
  const refused = async (why: string, hello: Hello) => {
    mac.server.toMac(JSON.stringify(hello))
    await phone.beat()
    assert.equal(mac.bridge.leases.active, lease, why)
    assert.deepEqual(released, [], why)
  }

  await refused('its own hello again', phone.hello)
  await refused('the hello of an earlier session', earlier.hello)
  await refused('a new session nobody signed', { ...(await freshHello()), signature_hex: '00'.repeat(64) })
  await refused('a new session under the signature of another', { ...(await freshHello()), signature_hex: phone.hello.signature_hex })
  await refused('the next epoch of this session, nobody signed', altered(phone.hello, { epoch: 2 }))
  await refused('an epoch after the first of a session this Mac does not have', await strayRekey())
  await refused('the first protocol, without the second key exchange', { ...handshake('client').initiate(['relay_audio']), from_device_id: PHONE })
  await refused('no payload at all', { ...phone.hello, ciphertext_b64: 'e30=' })
  await refused('a phone that is not paired', { ...(await freshHello()), from_device_id: '99999999-9999-4999-8999-999999999999' })

  // The session was not spoiled for its own next epoch either, and that hello does not count twice.
  await (await phone.rekey()).live()
  const renewed = mac.bridge.leases.active
  assert.notEqual(renewed, lease)
  assert.deepEqual(released, [lease?.id])
  mac.server.toMac(JSON.stringify(phone.hello))
  await phone.beat()
  assert.equal(mac.bridge.leases.active, renewed)
})

for (const stuck of ['before it has a lease', 'with its lease taken'] as const) {
  test(`a second hello while the first is still opening (${stuck}): only the newest ends up live`, async (t) => {
    let letGo = () => {}
    const held = new Promise<void>((resolve) => (letGo = resolve))
    let holds = 0
    const hold = async () => {
      if (holds++ === 0) await held
    }
    const mac = await fixtureMac(t, {
      mintFetch: async () => {
        if (stuck === 'with its lease taken') await hold()
        return Response.json({ name: 'auth_tokens/fixture' })
      },
    })
    const resolve = mac.bridge.resolveRemoteProvider.bind(mac.bridge)
    mac.bridge.resolveRemoteProvider = async () => {
      if (stuck === 'before it has a lease') await hold()
      return resolve()
    }
    const modes = ['gemini_ephemeral', 'relay_audio']

    const first = await mac.phone().call(modes)
    await eventually(() => holds > 0, 'the first to get stuck')
    const lease = mac.bridge.leases.active
    assert.equal(lease !== null, stuck === 'with its lease taken')
    let ends = 0
    lease?.principal.signal.addEventListener('abort', () => ends++)

    // The phone gave up on it and tries again. A copy of what it gave up on comes along.
    const second = await mac.phone().call(modes)
    mac.server.toMac(JSON.stringify(first.hello))
    await second.live()
    const live = mac.bridge.leases.active
    assert.equal(live?.id, second.lease)
    assert.equal(ends, lease ? 1 : 0)

    // The first wakes up late. It must not install itself, answer, or end the one that is live.
    letGo()
    await new Promise((done) => setTimeout(done, 50))
    mac.server.toMac(JSON.stringify(first.hello))
    await second.beat()
    assert.equal(mac.bridge.leases.active, live)
    assert.equal(first.acks, 0)
    assert.deepEqual(first.controls, [])
  })
}

test('a hello that comes twice opens once, and a new session wins over the renewal of the old one', async (t) => {
  const mac = await fixtureMac(t)
  const first = await mac.phone().call()
  mac.server.toMac(JSON.stringify(first.hello))
  await first.live()
  await mac.server.settled()
  assert.equal(first.acks, 1)
  assert.equal(mac.bridge.leases.active?.id, first.lease)

  await first.rekey()
  const second = await (await mac.phone().call()).live()
  await second.beat()
  assert.equal(mac.bridge.leases.active?.id, second.lease)
})

test('the Mac’s own voice session is not taken over by a hello', async (t) => {
  const mac = await fixtureMac(t)
  const own = mac.bridge.leases.acquireLocal('window-A')
  await mac.phone().call()
  await mac.server.settled()
  await new Promise((done) => setTimeout(done, 50))
  assert.equal(mac.bridge.leases.active, own)
})

test('a phone that only follows its messages does not keep the user from talking on this Mac, and a call does', async (t) => {
  const mac = await fixtureMac(t)
  const { leases } = mac.bridge
  const window = () => Object.assign(new EventEmitter(), { closed: 0, readyState: 1, send() {}, ping() {}, terminate() {}, close(code: number) { this.closed = code } })
  leases.acquireRemote({ deviceId: PHONE, sessionId: '6f9619ff-8b86-4011-b42d-00cf4fc964ff', epoch: 1, grants: ['voice', 'agents_read'] }, 'relay_audio')
  assert.equal(leases.isTalking, false)
  leases.heard(leases.active!.principal)
  assert.equal(leases.isTalking, true)
  const during = window()
  mac.bridge.handleConnection(during as never, 'window-A')
  assert.equal(during.closed, 4009)
  assert.equal(leases.active?.principal.kind, 'remote')

  const now = Date.now
  t.after(() => { Date.now = now })
  Date.now = () => now() + 6_000
  assert.equal(leases.isTalking, false)
  const after = window()
  mac.bridge.handleConnection(after as never, 'window-A')
  assert.notEqual(after.closed, 4009)
  assert.equal(leases.active?.principal.kind ?? 'local', 'local')
})
