import { expect, test } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error Hobkin CLI modules are plain ESM without .d.ts declarations
import { initialize } from '../../../packages/hobkin/src/cli/config.mjs'
// @ts-expect-error Hobkin CLI modules are plain ESM without .d.ts declarations
import { HobkinApplication } from '../../../packages/hobkin/src/cli/application.mjs'
// @ts-expect-error Hobkin CLI modules are plain ESM without .d.ts declarations
import { readReport } from '../../../packages/hobkin/src/cli/reports.mjs'
// @ts-expect-error Hobkin test helpers are plain ESM without .d.ts declarations
import { removeAfterTests } from '../../../packages/hobkin/test/helpers/fixture-home.mjs'
// @ts-expect-error Hobkin test helpers are plain ESM without .d.ts declarations
import { fakePi } from '../../../packages/hobkin/test/helpers/pi-session.mjs'
import hostFactory from '../host.ts'
import type { Screen } from '../contract.ts'

test('end-to-end ConferenceBridge + Conference Room tools + high-tier Facilitator + native Report with zero read-only locks', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-conf-e2e-')))
  removeAfterTests(root)
  initialize(root, { cwd: root })
  const project = join(root, 'workspace')
  mkdirSync(project)

  const lifetime = new AbortController()
  const toolCalls: string[] = []
  let toolsMap = new Map<string, (args: any, run: { agent: string; id: string }) => unknown>()
  const appRef: { current?: any } = {}
  let facilitatorCalls = 0
  let reportCalls = 0

  const app = await HobkinApplication.open(root, {
    createMain: fakePi(root).createMain,
    intervalMs: 60000,
    runHarness: async (request: any) => {
      if (request.purpose === 'conference-facilitator') {
        facilitatorCalls++
        const p = String(request.prompt)
        if (p.includes('Build the agenda')) {
          const ids = Object.keys(appRef.current.hobkins.records)
          return {
            status: 'completed',
            model: request.model,
            effort: request.effort,
            text: JSON.stringify({
              topics: [
                { title: 'Best positions', owner: ids[0], summary: 'Rank the top roles', covers: ['G1', 'C1'] },
                { title: 'Resume updates', owner: ids[1], summary: 'Pick resume edits', covers: ['G2', 'C2'] },
                { title: 'Career plan', owner: ids[2], summary: 'Agree on 90-day path', covers: ['G3', 'C3'] },
              ],
            }),
            cost: null,
          }
        }
        if (p.includes('Choose author_respond') || p.includes('Colleagues have answered')) {
          return {
            status: 'completed',
            model: request.model,
            effort: request.effort,
            text: JSON.stringify({ action: 'call_vote', note: 'Both sides are on the record. Voting is open.' }),
            cost: null,
          }
        }
        return {
          status: 'completed',
          model: request.model,
          effort: request.effort,
          text: '## Best positions\n\nApply to #60 and #90 first.\n\n## Resume updates\n\nHighlight GIS + fieldwork.\n\n## Career plan\n\nVerify permit expiry then pursue Ontario and Calgary offers.',
          cost: null,
        }
      }
      if (request.purpose === 'conference-report') {
        reportCalls++
        const mid = appRef.current.hobkins.binding({ kind: 'tier', tier: 'mid' })
        expect(request.model).toBe(mid.model)
        expect(request.effort).toBe(mid.effort)
        return { status: 'completed', text: '# Official Maria Conference Report\n\n| Topic | Outcome |\n| --- | --- |\n| Best positions | Approved |', cost: null }
      }
      // Normal durable turn (user OR conference turn with FULL tools intact!)
      expect(request.conferenceTurn).toBeUndefined()
      const state = await appRef.current.runtime.state()
      const runEntry = Object.values(state.runs as Record<string, any>).find((r: any) => r.harnessId === request.id)
      const agentRunId = runEntry?.id as string | undefined
      const agentId = runEntry?.hobkin?.id as string | undefined
      const prompt = String(request.prompt)

      if (agentRunId && agentId && prompt.startsWith('You are invited to this conference.')) {
        const room = /"room":\s*"([a-f0-9-]+)"/.exec(prompt)?.[1]
        if (room) {
          toolCalls.push(`join:${agentId}`)
          await toolsMap.get('join')!({ room, opening: `Firm opening from ${agentId}`, concerns: [`Key concern from ${agentId}`] }, { agent: agentRunId, id: crypto.randomUUID() })
          await toolsMap.get('note')!({ room, text: `Verified permit file from ~/Pessoal/CANADA by ${agentId}`, label: 'promising', source: '~/Pessoal/CANADA/permit.pdf:1' }, { agent: agentRunId, id: crypto.randomUUID() })
          return { status: 'completed', text: 'Joined and pinned evidence.', cost: null, sessionId: `sid-${agentId}` }
        }
      }
      if (agentRunId && agentId && prompt.startsWith('You lead this topic.')) {
        const room = /"room":\s*"([a-f0-9-]+)"/.exec(prompt)?.[1]
        const topic = /"topic":\s*\{\s*"id":\s*"(T\d+)"/.exec(prompt)?.[1]
        if (room && topic) {
          toolCalls.push(`propose:${agentId}:${topic}`)
          await toolsMap.get('propose')!({ room, topic, delivery: { kind: 'decision', answer: 'Check the first posting', who: 'Applicant', when: 'This week', check: 'Confirm terms', fallback: 'Use the reserve list' }, text: `Decision for ${topic}`, rationale: `Strong evidence for ${topic}`, evidence: ['~/Pessoal/CANADA/permit.pdf:1'] }, { agent: agentRunId, id: crypto.randomUUID() })
          return { status: 'completed', text: `Proposed on ${topic}.`, cost: null, sessionId: `sid-${agentId}` }
        }
      }
      if (agentRunId && agentId && prompt.startsWith('Review the open proposal')) {
        const room = /"room":\s*"([a-f0-9-]+)"/.exec(prompt)?.[1]
        const topic = /"topic":\s*\{\s*"id":\s*"(T\d+)"/.exec(prompt)?.[1]
        const motion = /"proposal":\s*\{\s*"id":\s*"([^"]+)"/.exec(prompt)?.[1]
        if (room && topic && motion) {
          toolCalls.push(`say:${agentId}:${topic}`)
          await toolsMap.get('say')!({ room, topic, motion, text: `Firm critique from ${agentId}`, objection: topic === 'T1' }, { agent: agentRunId, id: crypto.randomUUID() })
          return { status: 'completed', text: `Commented on ${topic}.`, cost: null, sessionId: `sid-${agentId}` }
        }
      }
      if (agentRunId && agentId && prompt.startsWith('Voting is open')) {
        const room = /"room":\s*"([a-f0-9-]+)"/.exec(prompt)?.[1]
        const motion = /"proposal":\s*\{\s*"id":\s*"([^"]+)"/.exec(prompt)?.[1]
        if (room && motion) {
          toolCalls.push(`vote:${agentId}:${motion}`)
          await toolsMap.get('vote')!({ room, motion, yes: true, reason: `Endorsed by ${agentId}` }, { agent: agentRunId, id: crypto.randomUUID() })
          return { status: 'completed', text: `Voted on ${motion}.`, cost: null, sessionId: `sid-${agentId}` }
        }
      }
      return { status: 'completed', text: 'Normal user reply.', cost: null, sessionId: `sid-${agentId ?? 'x'}` }
    },
  })
  appRef.current = app

  const part = await hostFactory({
    id: 'conference-room',
    live: true,
    options: {},
    log: () => {},
    changed: () => {},
    connected: () => true,
    hobkin: () => app as any,
    conferenceAgents: () => app.hobkins.conference.bind('conference-room', lifetime.signal),
    dataRoot: () => root,
    snapshotWork: () => ({}),
    startWorkflow: async () => { throw Error('unused') },
  })
  toolsMap = new Map((part.tools ?? []).map(t => [t.name, t.execute as any]))

  try {
    const h = app.hobkins
    const a1 = (await h.start({ cwd: project, engine: { kind: 'claude', model: 'opus', effort: 'high' }, title: 'Env' })).id
    const a2 = (await h.start({ cwd: project, engine: { kind: 'claude', model: 'opus', effort: 'high' }, title: 'GIS' })).id
    const a3 = (await h.start({ cwd: project, engine: { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high' }, title: 'QoL' })).id

    const inviteResult = JSON.parse(String(await toolsMap.get('invite')!({
      title: 'Maria Strategy',
      goal: 'Pick best positions, resume updates, and career plan',
      outputs: ['Best positions', 'Resume updates', 'Career plan'],
      reportOnly: true,
      invites: [
        { id: `durable:${a1}`, role: 'Env', agenda: 'Environmental career' },
        { id: `durable:${a2}`, role: 'GIS', agenda: 'GIS specialty' },
        { id: `durable:${a3}`, role: 'QoL', agenda: 'Income and QoL' },
      ],
    }, { agent: '#main', id: 'inv-1' })))
    const roomId = inviteResult.room as string
    expect(inviteResult.invited).toBe(3)

    // Verify ZERO read-only lock: none of the agents has readOnlyHold!
    for (const id of [a1, a2, a3]) expect(h.records[id].readOnlyHold).toBeUndefined()

    // Wait for the conference to complete through all 3 topics + report handoff.
    const watch = part.handlers!['conference-room.watch'] as (args: any) => Promise<Screen>
    let screen: Screen = await watch({ room: roomId })
    const deadline = Date.now() + 15_000
    while (screen.room?.status !== 'completed' && Date.now() < deadline) {
      screen = await watch({ room: roomId, version: screen.version })
    }
    expect(screen.room?.status).toBe('completed')
    expect(screen.room?.topics).toHaveLength(3)
    expect(screen.room?.topics?.every(t => t.status === 'decided')).toBe(true)
    expect(screen.room?.notebook.length).toBe(3)
    expect(screen.room?.report).toContain('Best positions')
    expect(facilitatorCalls).toBe(4) // agenda + moderate on each of the 3 topics under default Strong opinions / active facilitation
    expect(toolCalls.filter(c => c.startsWith('join:'))).toHaveLength(3)
    expect(toolCalls.filter(c => c.startsWith('propose:'))).toHaveLength(3)
    expect(toolCalls.filter(c => c.startsWith('vote:'))).toHaveLength(9)

    // Native Hobkin Report was written and listed!
    const reportId = `conference:${roomId}`
    await h.runner.jobs.get(reportId)
    await app.refresh()
    expect(reportCalls).toBe(1)
    expect(readReport(root, reportId, '')).toContain('Official Maria Conference Report')

    // Agents remain 100% interactive normal durable agents — user can message them right away!
    await h.say(a1, { text: 'Thanks, quick follow-up question' })
    await h.ending.get(a1)
    expect(h.records[a1].state).toBe('waiting')
    expect(h.records[a1].readOnlyHold).toBeUndefined()
  } finally {
    lifetime.abort()
    await part.close?.()
    await app.close()
  }
})

test('end-to-end swarm list -> propose -> approve -> restore real Pi & Claude sessions -> live Conference Room', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-swarm-conf-e2e-')))
  removeAfterTests(root)
  initialize(root, { cwd: root })
  const project = join(root, 'repo')
  const claudeRoot = join(root, 'claude-projects')
  mkdirSync(project, { recursive: true })
  const encoded = project.replace(/[^A-Za-z0-9]/g, '-')
  const claudeDir = join(claudeRoot, encoded)
  mkdirSync(claudeDir, { recursive: true })

  // Seed 2 real Pi subagent .jsonl files + 1 real Claude session file + 1 unrestorable Antigravity agent.
  const pi1 = join(root, 'pi-worker-1.jsonl')
  const pi2 = join(root, 'pi-worker-2.jsonl')
  writeFileSync(pi1, `${JSON.stringify({ type: 'session', version: 3, id: 'pi-s1', timestamp: '2026-12-25T00:00:00Z', cwd: project })}\n${JSON.stringify({ type: 'message', id: 'm1', message: { role: 'assistant', content: [{ type: 'text', text: 'Found auth race condition' }] } })}\n`)
  writeFileSync(pi2, `${JSON.stringify({ type: 'session', version: 3, id: 'pi-s2', timestamp: '2026-12-25T00:00:00Z', cwd: project })}\n${JSON.stringify({ type: 'message', id: 'm2', message: { role: 'assistant', content: [{ type: 'text', text: 'Benchmarked query latency' }] } })}\n`)
  const claudeUuid = '11111111-2222-4333-8444-555555555555'
  writeFileSync(join(claudeDir, `${claudeUuid}.jsonl`), `${JSON.stringify({ type: 'session-owner', sessionId: claudeUuid })}\n`)

  const lifetime = new AbortController()
  const seenSessions: { harness: string; sessionFile?: string; resume?: string }[] = []
  let toolsMap = new Map<string, (args: any, run: { agent: string; id: string }) => unknown>()
  const appRef: { current?: any } = {}

  const app = await HobkinApplication.open(root, {
    createMain: fakePi(root).createMain,
    intervalMs: 60000,
    runHarness: async (request: any) => {
      if (request.purpose === 'conference-facilitator') {
        const p = String(request.prompt)
        if (p.includes('Build the agenda')) {
          const ids = Object.keys(appRef.current.hobkins.records).filter(id => id !== leadId)
          return {
            status: 'completed', model: request.model, effort: request.effort, cost: null,
            text: JSON.stringify({
              topics: [
                { title: 'Auth race fix', owner: ids[0], summary: 'Agree on locking', covers: ['G1'] },
                { title: 'Query optimization', owner: ids[1], summary: 'Agree on index', covers: ['C1'] },
                { title: 'Rollout plan', owner: ids[2], summary: 'Agree on rollout', covers: ['C2'] },
              ],
            }),
          }
        }
        return { status: 'completed', model: request.model, effort: request.effort, cost: null, text: JSON.stringify({ action: 'call_vote', note: 'Vote now.' }) }
      }
      if (request.purpose === 'conference-report') {
        return { status: 'completed', text: '# Swarm Conference Report\n\nAll settled.', cost: null }
      }
      seenSessions.push({ harness: request.harness, sessionFile: request.sessionFile, resume: request.resume })
      const state = await appRef.current.runtime.state()
      const runEntry = Object.values(state.runs as Record<string, any>).find((r: any) => r.harnessId === request.id)
      const agentRunId = runEntry?.id as string | undefined
      const prompt = String(request.prompt)
      const room = /"room":\s*"([a-f0-9-]+)"/.exec(prompt)?.[1]
      if (agentRunId && room && prompt.startsWith('You are invited to this conference.')) {
        await toolsMap.get('join')!({ room, opening: 'Bringing my restored swarm context', concerns: ['Key concern'] }, { agent: agentRunId, id: crypto.randomUUID() })
      } else if (agentRunId && room && prompt.startsWith('You lead this topic.')) {
        const topic = /"topic":\s*\{\s*"id":\s*"(T\d+)"/.exec(prompt)?.[1]
        if (topic) await toolsMap.get('propose')!({ room, topic, delivery: { kind: 'finding', answer: 'Hold rollout', limit: 'Unknown traffic', check: 'Measure the peak' }, text: `Decision ${topic}`, rationale: 'From restored session' }, { agent: agentRunId, id: crypto.randomUUID() })
      } else if (agentRunId && room && prompt.startsWith('Review the open proposal')) {
        const topic = /"topic":\s*\{\s*"id":\s*"(T\d+)"/.exec(prompt)?.[1]
        const motion = /"proposal":\s*\{\s*"id":\s*"([^"]+)"/.exec(prompt)?.[1]
        if (topic && motion) await toolsMap.get('say')!({ room, topic, motion, text: 'Checked from my prior run.', objection: false }, { agent: agentRunId, id: crypto.randomUUID() })
      } else if (agentRunId && room && prompt.startsWith('Voting is open')) {
        const motion = /"proposal":\s*\{\s*"id":\s*"([^"]+)"/.exec(prompt)?.[1]
        if (motion) await toolsMap.get('vote')!({ room, motion, yes: true, reason: 'Agreed' }, { agent: agentRunId, id: crypto.randomUUID() })
      }
      return { status: 'completed', text: 'Done.', cost: null, sessionId: request.resume ?? null }
    },
  })
  appRef.current = app
  app.hobkins.claudeProjectsDir = claudeRoot

  const leadId = (await app.hobkins.start({ cwd: project, engine: { kind: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high' }, title: 'Lead' })).id
  // Record 3 restorable subagents (2 Pi + 1 Claude) + 1 non-restorable Antigravity subagent.
  app.hobkins.recordSwarmAgent({ parentId: leadId, key: 't/auth/r1', name: 'auth-lane', role: 'write', cwd: project, engine: 'pi', model: 'openai-codex/gpt-6.3-astra', effort: 'high', status: 'completed', task: 'Audit auth', summary: 'Found auth race condition', changedPaths: ['src/auth.ts'], piSessionFile: pi1, completedAt: 1000 })
  app.hobkins.recordSwarmAgent({ parentId: leadId, key: 't/db/r2', name: 'db-lane', role: 'read', cwd: project, engine: 'pi', model: 'google-ai-ultra/gemini-4-neon', effort: 'high', status: 'completed', task: 'Profile DB', summary: 'Benchmarked query latency', piSessionFile: pi2, completedAt: 1001 })
  app.hobkins.recordSwarmAgent({ parentId: leadId, key: 't/ui/r3', name: 'ui-lane', role: 'write', cwd: project, engine: 'claude', model: 'opus', effort: 'high', status: 'completed', task: 'Review UI', summary: 'Checked modal focus', claudeSessionId: claudeUuid, completedAt: 1002 })
  app.hobkins.recordSwarmAgent({ parentId: leadId, key: 't/agy/r4', name: 'agy-lane', role: 'read', cwd: project, engine: 'antigravity', model: 'neon', effort: 'high', status: 'completed', task: 'Read docs', summary: 'Summarized docs', completedAt: 1003 })

  const part = await hostFactory({
    id: 'conference-room', live: true, options: {}, log: () => {}, changed: () => {}, connected: () => true,
    hobkin: () => app as any,
    conferenceAgents: () => app.hobkins.conference.bind('conference-room', lifetime.signal),
    dataRoot: () => root, snapshotWork: () => ({}), startWorkflow: async () => { throw Error('unused') },
  })
  toolsMap = new Map((part.tools ?? []).map(t => [t.name, t.execute as any]))

  try {
    const leadCall = { agent: `hobkin:${leadId}:1`, id: 'sw-1' }
    const listed = JSON.parse(String(await toolsMap.get('list_swarm')!({}, leadCall)))
    expect(listed.total).toBe(4)
    expect(listed.restorableCount).toBe(3)
    expect(listed.canProposeConference).toBe(true)
    expect(listed.agents.find((a: any) => a.name === 'agy-lane').restorable).toBe(false)

    // Proposing with the non-restorable Antigravity agent must fail!
    await expect(toolsMap.get('propose_swarm')!({
      title: 'Bad', goal: 'Test',
      participants: [
        { key: 't/auth/r1', role: 'Auth', agenda: 'Auth' },
        { key: 't/db/r2', role: 'DB', agenda: 'DB' },
        { key: 't/agy/r4', role: 'Agy', agenda: 'Agy' },
      ],
    }, leadCall)).rejects.toThrow(/restor/i)

    // Proposing with the 3 restorable agents succeeds and spawns ZERO durable agents until approved!
    const beforeDurables = Object.keys(app.hobkins.records).length
    const proposed = JSON.parse(String(await toolsMap.get('propose_swarm')!({
      title: 'Swarm Architecture Debate',
      goal: 'Reconcile auth, DB, and UI findings',
      outputs: ['Final ship plan'],
      reportOnly: true,
      project,
      participants: [
        { key: 't/auth/r1', role: 'Auth specialist', agenda: 'Defend lock design' },
        { key: 't/db/r2', role: 'DB specialist', agenda: 'Defend index tradeoffs' },
        { key: 't/ui/r3', role: 'UI specialist', agenda: 'Defend modal behavior' },
      ],
    }, leadCall)))
    expect(proposed.status).toBe('pending')
    expect(proposed.excluded).toHaveLength(1)
    expect(proposed.excluded[0].name).toBe('agy-lane')
    expect(Object.keys(app.hobkins.records).length).toBe(beforeDurables)

    // User approves -> restores all 3 exact sessions (2 Pi .jsonl copies + 1 Claude --resume UUID) and launches live room!
    const approved = await part.handlers!['conference-room.approve-swarm']!({ proposal: proposed.proposalId, confirm: true } as never) as { roomId: string; agents: { id: string; name: string }[] }
    expect(approved.agents).toHaveLength(3)
    expect(Object.keys(app.hobkins.records).length).toBe(beforeDurables + 3)

    // Wait for the restored swarm conference to run to completion!
    const watch = part.handlers!['conference-room.watch'] as (args: any) => Promise<Screen>
    let screen: Screen = await watch({ room: approved.roomId })
    const deadline = Date.now() + 15_000
    while (screen.room?.status !== 'completed' && Date.now() < deadline) {
      screen = await watch({ room: approved.roomId, version: screen.version })
    }
    expect(screen.room?.status).toBe('completed')
    expect(screen.room?.topics?.map(t => t.title)).toEqual(['Final ship plan'])

    // Verify the restored Pi durable agents inherited the exact prior session content AND the Claude durable resumed the exact UUID!
    const restoredAuth = approved.agents.find(a => a.name === 'auth-lane')!
    const restoredUi = approved.agents.find(a => a.name === 'ui-lane')!
    expect(readFileSync(app.hobkins.records[restoredAuth.id].sessionFile, 'utf8')).toContain('Found auth race condition')
    expect(app.hobkins.records[restoredUi.id].engineSession).toBe(claudeUuid)
    expect(seenSessions.some(s => s.harness === 'claude' && s.resume === claudeUuid)).toBe(true)
  } finally {
    lifetime.abort()
    await part.close?.()
    await app.close()
  }
})
