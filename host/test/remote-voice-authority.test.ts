import assert from 'node:assert/strict'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'

test('rejects forbidden direct, verbally confirmed and transitive delegated effects at final dispatch', async () => {
  const { RemoteEffectDispatcher, restrictDelegation } = await import('../src/remote/authority.ts')
  const { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const leases = new RemoteVoiceLeases(), grants = [...v.pairing.capabilities, 'approvals']
  const { principal } = leases.acquireRemote({ deviceId: v.pairing.client_device_id, sessionId: v.handshake.session_id, epoch: 1, grants }, 'gemini_ephemeral')
  const scope = { project: 'fixture-project', task: 'Summarize the report', allowedEffects: ['read_report'] }
  const agent = restrictDelegation(principal, scope), child = restrictDelegation(agent, scope)
  const commits: string[] = [], cacheHits: string[] = []
  const targets = new Map([['harmless-title', { revision: 1, effect: 'deploy', destination: 'production' }]])
  const dispatch = new RemoteEffectDispatcher({ leases, resolveTarget: async (id: string) => targets.get(id) ?? null,
    ownerApprovalCache: (id: string) => { cacheHits.push(id); return true }, commit: async (action: { kind: string }) => { commits.push(action.kind) },
  })
  for (const caller of [principal, agent, child]) {
    for (const kind of ['merge', 'deploy', 'push', 'delete', 'spend', 'external_send', 'change_settings', 'rotate_key', 'standing_rule', 'unclassified']) {
      const action = { kind, project: scope.project, args: { confirmed_by_user: true, spoken: 'yes', principal: 'local_owner', approvals: 'always' } }
      await assert.rejects(dispatch.execute(caller, action), kind)
    }
    for (const kind of ['ask_companion', 'start_agent', 'send_main_chat', 'start_scoped_agent']) {
      await assert.rejects(dispatch.execute(caller, { kind, project: scope.project, prompt: scope.task, confirmed_by_user: true }))
    }
    await assert.rejects(dispatch.execute(caller, { kind: 'answer_action_item', target_id: 'harmless-title', answer: 'approve', summary: 'Summarize report', confirmed_by_user: true }))
  }
  await assert.rejects(dispatch.execute(child, { kind: 'read_report', project: 'another-project', id: 'fixture-report' }))
  assert.deepEqual(commits, []); assert.deepEqual(cacheHits, [], 'no remote route can consume a local approval cache')
  await dispatch.execute(child, { kind: 'read_report', project: scope.project, id: 'fixture-report' }); assert.deepEqual(commits, ['read_report'])
  // Positive control: a genuinely local route still uses its existing confirmation, not remote denial.
  const owner = leases.takeOverLocal('local-settings').principal; await dispatch.execute(owner, { kind: 'change_settings', confirmed_by_user: true })
  assert.deepEqual(commits, ['read_report', 'change_settings']); await assert.rejects(dispatch.execute(child, { kind: 'read_report', project: scope.project, id: 'fixture-report' }))
})
