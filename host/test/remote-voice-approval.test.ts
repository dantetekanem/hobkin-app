import assert from 'node:assert/strict'
import { createPrivateKey, sign } from 'node:crypto'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'

const signer = (seed: string) => createPrivateKey({ key: Buffer.from('302e020100300506032b657004220420' + seed, 'hex'), type: 'pkcs8', format: 'der' })
function barrier() { let release = () => {}; const reached = new Promise<void>(resolve => { release = resolve }); return { reached, release } }

test('executes exactly one signed bound action and refuses stale, denied, replayed, raced or unsigned approvals', async () => {
  const { RemoteApprovals } = await import('../src/remote/approvals.ts')
  const { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const p = v.pairing, h = v.handshake, a = v.approval, start = 1_800_000_000_000
  const signBytes = (challengeId: string, digest: string, nonce: string, decision: 'approve' | 'deny', seed = p.client_ed25519.priv_hex) => sign(null, Buffer.from(['hobkin-approval-v1', p.client_device_id, p.host_device_id, h.session_id, challengeId, digest, nonce, decision].join('\n')), signer(seed)).toString('hex')
  for (const decision of ['approve', 'deny'] as const) assert.equal(signBytes(a.challenge_id, a.action_digest_sha256, a.nonce_hex, decision), a[decision].signature_hex)
  for (const scenario of ['approve', 'no-grant', 'hidden-deploy', 'always', 'denied', 'wrong-signer', 'wrong-digest', 'wrong-nonce', 'spoken', 'expired', 'changed-target', 'commit-race', 'commit-edited', 'revoked', 'rekey', 'indeterminate']) {
    const leases = new RemoteVoiceLeases(), peer = { deviceId: p.client_device_id, sessionId: h.session_id, epoch: 1, grants: scenario === 'no-grant' ? p.capabilities : [...p.capabilities, 'approvals'] }
    const lease = leases.acquireRemote(peer, 'relay_audio'), principal = lease.principal
    let now = start, target = { id: 'row-27', revision: 3, effect: 'choose_draft_title', destination: 'local_draft', choices: ['short', 'long'] }, pinned = true
    const entered = barrier(), gate = barrier(), commits: unknown[] = []
    const approvals = new RemoteApprovals({ leases, hostDeviceId: p.host_device_id, now: () => now, pinFor: () => pinned ? { ed25519: p.client_ed25519.pub_hex, grants: peer.grants } : null,
      resolveTarget: async () => structuredClone(target), prepareCommit: async () => { if (scenario.startsWith('commit-')) { entered.release(); await gate.reached } },
      commit: async (intent: unknown) => { commits.push(structuredClone(intent)); if (scenario === 'indeterminate') throw Error('unknown outcome') },
    })
    const proposal = { kind: 'answer_action_item', targetId: target.id, revision: target.revision, parameters: { answer: 'short' }, summary: 'Choose short for row-27 (revision 3)' }, frozen = structuredClone(proposal)
    if (scenario === 'hidden-deploy') target = { ...target, effect: 'deploy', destination: 'production' }
    if (scenario === 'always') proposal.parameters.answer = 'always'
    if (['no-grant', 'hidden-deploy', 'always'].includes(scenario)) { await assert.rejects(approvals.issue(principal, proposal)); assert.deepEqual(commits, []); continue }
    const c = await approvals.issue(principal, proposal)
    assert.equal(c.lease_id, lease.id); assert.equal(c.session_id, h.session_id); assert.equal(c.summary, proposal.summary); assert.equal(c.target_id, target.id)
    assert.match(c.action_digest_sha256, /^[0-9a-f]{64}$/); assert.match(c.nonce_hex, /^[0-9a-f]{32}$/); assert.equal(Date.parse(c.expires_at) - start, 60_000)
    proposal.parameters.answer = 'long' // original caller cannot mutate what was displayed
    const decision = scenario === 'denied' ? 'deny' : 'approve'
    const response = { type: 'approval_response', ctrl_seq: 1, lease_id: lease.id, challenge_id: c.challenge_id, decision,
      signature_hex: signBytes(c.challenge_id, scenario === 'wrong-digest' ? '00'.repeat(32) : c.action_digest_sha256, scenario === 'wrong-nonce' ? '00'.repeat(16) : c.nonce_hex, decision, scenario === 'wrong-signer' ? p.host_ed25519.priv_hex : p.client_ed25519.priv_hex),
    }
    if (scenario === 'expired') now += 60_000
    if (scenario === 'changed-target') target = { ...target, revision: 4, destination: 'external_send' }
    if (scenario === 'revoked') pinned = false
    if (scenario === 'rekey') { leases.release(lease); leases.acquireRemote({ ...peer, epoch: 2 }, 'relay_audio') }
    const submit = () => approvals.respond(principal, scenario === 'spoken' ? { ...response, signature_hex: '', confirmed_by_user: true } : response)
    if (scenario.startsWith('commit-')) {
      const pending = submit(); await entered.reached
      if (scenario === 'commit-race') leases.takeOverLocal('owner'); else target = { ...target, revision: 4, effect: 'deploy' }
      gate.release(); assert.notEqual((await pending).status, 'executed')
    } else {
      const results = await Promise.all([submit(), submit()]); const statuses = results.map((r: { status: string }) => r.status).sort()
      const expected = scenario === 'approve' ? 'executed' : scenario === 'denied' ? 'denied' : scenario === 'indeterminate' ? 'indeterminate' : scenario === 'expired' ? 'expired' : 'invalid'
      assert.ok(statuses.includes(expected), `${scenario}: ${statuses}`); assert.ok(statuses.includes('invalid') || scenario === 'expired')
    }
    if (scenario === 'denied') {
      const later = { ...response, decision: 'approve', signature_hex: signBytes(c.challenge_id, c.action_digest_sha256, c.nonce_hex, 'approve') }
      assert.equal((await approvals.respond(principal, later)).status, 'invalid')
    }
    assert.notEqual((await submit()).status, 'executed'); assert.deepEqual(commits, ['approve', 'indeterminate'].includes(scenario) ? [frozen] : [], scenario)
  }
})
