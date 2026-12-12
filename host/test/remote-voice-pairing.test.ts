import assert from 'node:assert/strict'
import { createPrivateKey, sign } from 'node:crypto'
import { test } from 'node:test'
import vectors from '#shared/test/remote-e2ee-vectors.json'

test('pairs the exact independently verified claim within 120 seconds with minimal or explicitly opted-in grants', async () => {
  const { RemotePairing } = await import('../src/remote/pairing.ts')
  const p = vectors.pairing, start = Date.UTC(2026, 0, 1), key = createPrivateKey({ format: 'der', type: 'pkcs8', key: Buffer.from('302e020100300506032b657004220420' + p.host_ed25519.priv_hex, 'hex') })
  for (const scenario of ['default', 'opt-in', 'expired', 'unconfirmed', 'changed-key', 'changed-grants', 'api-refused']) {
    let now = start
    const grants = scenario === 'opt-in' ? [...p.capabilities, 'approvals'].sort() : p.capabilities
    const opened = { pairing_id: p.pairing_id, host_device_id: p.host_device_id, challenge_nonce: p.challenge_nonce, pairing_code: 'fixture-code', requested_capabilities: grants, expires_at: new Date(start + 120_000).toISOString() }
    const claim = { ...opened, state: 'claimed', claimed_device_id: p.client_device_id, claimed_device_name: 'Test phone', claimed_ed25519_pub: p.client_ed25519.pub_hex, claimed_x25519_pub: p.client_x25519.pub_hex, sas_code: '999-999' }
    const pins: unknown[] = [], signatures: string[] = []
    const pairing = new RemotePairing({ now: () => now,
      host: { deviceId: p.host_device_id, ed25519: p.host_ed25519.pub_hex, x25519: p.host_x25519.pub_hex, sign: (bytes: Uint8Array) => sign(null, bytes, key) },
      api: {
        open: async (caps: readonly string[]) => { assert.deepEqual([...caps].sort(), grants); return structuredClone(opened) },
        status: async () => structuredClone(claim),
        approve: async (id: string, signature: string) => {
          assert.equal(id, p.pairing_id); signatures.push(signature)
          if (scenario === 'api-refused') throw Error('declined')
          return { id: p.client_device_id, identity_ed25519_pub: claim.claimed_ed25519_pub, exchange_x25519_pub: claim.claimed_x25519_pub, capabilities: grants, paired_host_device_id: p.host_device_id, trust_state: 'active' }
        },
      }, pinApproved: (pin: unknown) => { pins.push(pin) },
    })
    const qr = await pairing.open({ allowApprovals: scenario === 'opt-in' })
    assert.equal(qr.expiresAt, start + 120_000); assert.ok(qr.code); assert.deepEqual(pins, [])
    const displayed = await pairing.inspect(qr.id); assert.equal(displayed.sasCode, p.sas_code, 'derive SAS, ignore the API display')
    if (scenario === 'changed-key') claim.claimed_x25519_pub = p.host_x25519.pub_hex
    if (scenario === 'changed-grants') claim.requested_capabilities = [...grants, 'agents_steer']
    now += scenario === 'expired' ? 120_000 : 119_999
    const confirm = () => pairing.confirm(displayed, { sasMatches: scenario !== 'unconfirmed' })
    if (scenario === 'default' || scenario === 'opt-in') {
      await confirm()
      assert.deepEqual(pins, [{ deviceId: p.client_device_id, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants }])
      const canonical = p.approval_canonical_utf8.split('\n').slice(0, -1).concat(grants.join(',')).join('\n')
      assert.deepEqual(signatures, [sign(null, Buffer.from(canonical), key).toString('hex')])
    } else {
      await assert.rejects(confirm); assert.deepEqual(pins, []); assert.equal(signatures.length, scenario === 'api-refused' ? 1 : 0)
      await assert.rejects(confirm, 'closed attempts cannot later establish trust'); assert.deepEqual(pins, [])
    }
  }
})
