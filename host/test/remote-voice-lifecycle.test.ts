import assert from 'node:assert/strict'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'

function deferred() { let release = () => {}; const promise = new Promise<void>(done => { release = done }); return { promise, release } }

test('discards pending work on lifecycle loss and never dispatches mailbox, stale callback or replay traffic', async () => {
  const { RemoteVoiceRuntime } = await import('../src/remote/runtime.ts'), { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const p = v.pairing, h = v.handshake
  for (const lost of ['host_sleeping', 'offline', 'connection_lost', 'rekey', 'host_takeover', 'restart', 'heartbeat_timeout'] as const) {
    const leases = new RemoteVoiceLeases(), started = deferred(), finish = deferred(), effects: string[] = [], out: unknown[] = [], logs: string[] = []
    let now = 1_800_000_000_000
    const create = () => new RemoteVoiceRuntime({ leases, now: () => now, emit: (msg: unknown) => { out.push(msg) }, audit: (line: string) => { logs.push(line) },
      pinFor: () => ({ deviceId: p.client_device_id, ed25519: p.client_ed25519.pub_hex, x25519: p.client_x25519.pub_hex, grants: [...p.capabilities, 'approvals'] }),
      prepareTool: async (call: { call_id: string }) => {
        if (call.call_id === 'pending') { started.release(); await finish.promise }
        return () => { effects.push(call.call_id); return { saved: true } }
      },
    })
    const runtime = create(), peer = { deviceId: p.client_device_id, sessionId: h.session_id, epoch: 1 }, old = runtime.attachAuthenticated(peer, 'relay_audio')
    const call = (id: string, seq: number) => ({ type: 'tool_call', ctrl_seq: seq, lease_id: old.leaseId, call_id: id, name: 'save_remote_note', args: { text: 'fixture-private-note' } })
    await old.handleControl(call('committed', 1)); assert.deepEqual(effects, ['committed'])
    const action = await old.issueApproval({ kind: 'start_scoped_agent', targetId: 'fixture-project', revision: 1, parameters: { task: 'Summarize the fixture' }, summary: 'Summarize the fixture in fixture-project' })
    const pending = old.handleControl(call('pending', 2)); const settlement = Promise.allSettled([pending]); await started.promise
    if (lost === 'heartbeat_timeout') { now += 30_000; runtime.checkHeartbeat() }
    else runtime.invalidate(lost)
    assert.equal(runtime.state().active, null, lost); assert.equal(leases.active, null); assert.ok(!old.isLive)
    const next = lost === 'restart' ? create() : runtime
    const resumed = next.attachAuthenticated({ ...peer, epoch: lost === 'rekey' ? 2 : 1, sessionId: lost === 'rekey' ? peer.sessionId : p.pairing_id }, 'relay_audio')
    const outbound = out.length; finish.release(); await settlement; assert.deepEqual(effects, ['committed']); assert.equal(out.length, outbound, 'old completion cannot settle into new session')
    const stale = { type: 'approval_response', ctrl_seq: 3, challenge_id: action.challenge_id, lease_id: old.leaseId, decision: 'approve', signature_hex: v.approval.approve.signature_hex }
    assert.notEqual(resumed.leaseId, old.leaseId); assert.equal(next.hasPendingApproval(action.challenge_id), false)
    for (const msg of [call('pending', 2), stale, h.hello_init.payload, { type: 'chat_send', text: 'fixture-private-note' }]) assert.equal(await next.handleMailbox(p.client_device_id, msg), 'discarded')
    await assert.rejects(old.handleControl(call('committed', 1))); await assert.rejects(resumed.handleControl(stale)); assert.deepEqual(effects, ['committed'])
    assert.ok(logs.length > 0); assert.ok(!logs.join(' ').includes('fixture-private-note') && !logs.join(' ').includes(stale.signature_hex)); next.invalidate('connection_lost')
  }
})
