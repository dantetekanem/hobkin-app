import assert from 'node:assert/strict'
import { test } from 'node:test'
import v from '#shared/test/remote-e2ee-vectors.json'
import { buildVoiceSystemInstruction, executeVoiceTool, gatherVoiceBrainSnapshot, voiceToolDeclarations, type VoiceHostSeat } from '../src/voice/tools.ts'

test('projects only granted safe context, tools, reads, notes and updates without private sentinels', async () => {
  const { RemoteVoiceLeases } = await import('../src/remote/leases.ts')
  const { projectCompanionUpdate } = await import('../src/remote/principal.ts')
  const leases = new RemoteVoiceLeases(), peer = { deviceId: v.pairing.client_device_id, sessionId: v.handshake.session_id, epoch: 1, grants: v.pairing.capabilities }
  const lease = leases.acquireRemote(peer, 'relay_audio'), principal = lease.principal
  const secret = 'LOCAL_ONLY_SENTINEL_9238', visible = 'Fixture agent', notes: string[] = [], forbidden: string[] = []
  const localOnly = async () => { forbidden.push('unrestricted effect'); throw Error(secret) }
  const seat = {
    home: '/fixture/' + secret, dataRoot: () => '/fixture/' + secret,
    listHobkins: async () => [{ id: 'a1b2c3d4', title: visible, state: 'running', cwd: '/' + secret, last: { status: 'ok', said: secret, at: 'now' }, unknownField: secret }],
    listRuns: () => [], readHobkin: localOnly, startHobkin: localOnly, sayHobkin: localOnly, endHobkin: localOnly, stopRun: localOnly, sayRun: localOnly, openScreen: () => { forbidden.push('navigation') },
    listMemories: async () => [{ name: secret, kind: 'private', description: secret }], recentChat: () => [{ role: 'user', text: secret }],
    sendMainChat: localOnly, markAllReportsRead: localOnly, saveMemory: localOnly, saveRemoteNote: async (text: string) => { notes.push(text); return { saved: true, localPath: '/' + secret } },
  } satisfies VoiceHostSeat
  const brain = await gatherVoiceBrainSnapshot(seat, undefined, undefined, principal)
  const prompt = buildVoiceSystemInstruction(undefined, brain, undefined, undefined, { principal })
  const tools = voiceToolDeclarations(true, principal), names = tools.map(tool => tool.name)
  assert.ok(prompt.includes(visible)); assert.doesNotMatch(prompt, /LIVE MAC & HOBKIN TOOLS|confirmed_by_user|open_url.*IMMEDIATELY/i)
  for (const name of ['list_action_items', 'list_reports', 'read_report', 'list_agents', 'read_recent_chat', 'search_memory', 'save_remote_note']) assert.ok(names.includes(name), name)
  for (const name of ['ask_companion', 'start_agent', 'browser_control', 'send_main_chat', 'answer_action_item', 'mark_all_reports_read']) assert.ok(!names.includes(name), name)
  const call = (name: string, args = {}) => executeVoiceTool(seat, name, args, undefined, { principal })
  await assert.rejects(call('mark_all_reports_read'))
  const agents = await call('list_agents'), chat = await call('read_recent_chat'), memory = await call('search_memory', { query: secret }), note = await call('save_remote_note', { text: 'Remember the draft title' })
  assert.ok(JSON.stringify(agents.output).includes(visible)); assert.deepEqual(notes, ['Remember the draft title'])
  await assert.rejects(call('save_remote_note', { text: 'x'.repeat(100_000) })); assert.equal(notes.length, 1)
  const update = projectCompanionUpdate(principal, { kind: 'agent_status', id: 'a1b2c3d4', title: visible, state: 'completed', rawTranscript: secret })
  assert.ok(update && JSON.stringify(update).includes(visible)); assert.equal(projectCompanionUpdate(principal, { kind: 'unknown', text: secret }), null)
  assert.ok(!JSON.stringify([brain, prompt, tools, agents, chat, memory, note, update]).includes(secret)); assert.deepEqual(forbidden, [])
  leases.release(lease); const limited = leases.acquireRemote({ ...peer, epoch: 2, grants: ['voice'] }, 'relay_audio').principal
  assert.ok(!voiceToolDeclarations(true, limited).some(tool => tool.name === 'list_agents'))
  await assert.rejects(executeVoiceTool(seat, 'list_agents', { grants: ['agents_read'] }, undefined, { principal: limited }))
  await assert.rejects(call('save_remote_note', { text: 'after release' })); assert.equal(notes.length, 1)
})
