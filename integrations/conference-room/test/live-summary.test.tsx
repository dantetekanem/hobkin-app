import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { IntegrationHost } from '#host/integration-host.ts'
import type { ConferenceAgents, ConferenceMember } from '#host/integration-contract.ts'
import { mountView } from '../../../ui/test/view-draws.ts'
import type { LiveSummary, Room, Screen } from '../contract.ts'
import { Coordinator } from '../coordinator.ts'
import host from '../host.ts'
import manifest from '../integration.ts'
import { Journal } from '../journal.ts'
import { LiveSummarizer, type FastAsk } from '../live-summary.ts'
import {
  buildSummaryFeed,
  deterministicRightNow,
  itemSummaryText,
  resolveRightNow,
  sanitizeModelSummary,
  summaryContentKey,
} from '../live-summary-model.ts'
import { ConferencePage } from '../window/ConferenceRoom.tsx'
import { RoomView } from '../window/RoomView.tsx'
import type { Watch } from '../window/model.ts'

const ids = ['a1111111', 'b2222222', 'c3333333'] as const
const people = ['Ada', 'Bo', 'Cy'] as const

function makeRoom(change: Partial<Room> = {}): Room {
  return {
    id: 'room-1',
    revision: 6,
    title: 'Release strategy',
    project: '',
    goal: 'Choose the rollout plan and safety checks.',
    web: false,
    createdAt: 1_700_000_000_000,
    minutes: 30,
    deadline: 1_700_001_800_000,
    status: 'live',
    tools: true,
    members: ids.map((id, i) => ({
      id,
      name: people[i]!,
      project: '',
      engine: 'pi',
      model: 'test',
      effort: 'low',
      percent: 0,
      role: 'Specialist',
      agenda: 'Check details',
      status: 'joined',
      opening: `${people[i]} opening`,
    })),
    topics: [
      { id: 'T1', title: 'Canary window', owner: ids[0], summary: 'Set canary hours', concerns: [], status: 'decided', outcome: 'Run 24h canary.' },
      { id: 'T2', title: 'Rollback trigger', owner: ids[1], summary: 'Set error threshold', concerns: [], status: 'open' },
    ],
    motions: [
      {
        id: 'P1', version: 1, parents: [], author: ids[0], text: 'Run 24h canary.', rationale: 'Safe',
        evidence: [], challenger: '', topic: 'T1', status: 'approved',
        votes: ids.map(by => ({ by, yes: true, reason: 'Solid guardrail.' })),
      },
      {
        id: 'P2', version: 1, parents: [], author: ids[1], text: 'Auto-rollback above 1% errors over 5 minutes.', rationale: 'Fast recovery',
        evidence: [], challenger: '', topic: 'T2', status: 'open', votes: [],
      },
    ],
    notebook: [],
    done: [],
    entries: [
      { id: 'e1', at: 1_700_000_010_000, by: ids[0], kind: 'note', text: 'First evidence note on error budget and SLO targets across all services.' },
      { id: 'e2', at: 1_700_000_020_000, by: ids[0], kind: 'note', text: 'Second evidence note on historical rollback timings from Q3 incidents.' },
      { id: 'e3', at: 1_700_000_030_000, by: ids[0], kind: 'join', text: 'We should gate production traffic behind a 24-hour canary with automatic error budget checks before full rollout.' },
      { id: 'e4', at: 1_700_000_040_000, by: 'facilitator', kind: 'agenda', text: '1. Canary window · Ada\n2. Rollback trigger · Bo' },
      { id: 'e5', at: 1_700_000_050_000, by: ids[1], kind: 'propose', motion: 'P2', topic: 'T2', text: 'Auto-rollback above 1% errors over 5 minutes, with pager alert and frozen deploys until reviewed by on-call.' },
      { id: 'e6', at: 1_700_000_060_000, by: ids[2], kind: 'say', motion: 'P2', topic: 'T2', objection: true, text: '**Objection:** 1% over 5 minutes is too slow for checkout spikes; trigger rollback at 0.5% over 2 minutes with automated traffic drain.' },
    ],
    ...change,
  }
}

const waitMs = (ms: number) => new Promise<void>(resolve => setTimeout(resolve, ms))

async function waitUntil(check: () => boolean, timeoutMs = 2000) {
  const end = Date.now() + timeoutMs
  while (Date.now() < end) {
    if (check()) return
    await waitMs(10)
  }
  throw Error('Timed out waiting for condition')
}

describe('live summary model', () => {
  test('groups consecutive notes by the same author, cleans vote prefixes, and keeps summaries short', () => {
    const room = makeRoom({
      entries: [
        ...makeRoom().entries,
        { id: 'e7', at: 1_700_000_070_000, by: ids[0], kind: 'vote', motion: 'P1', topic: 'T1', text: 'Yes: Yes. Protects production traffic during peak traffic without delaying the launch window.' },
        { id: 'e8', at: 1_700_000_080_000, by: ids[2], kind: 'vote', motion: 'P1', topic: 'T1', text: 'No: No — we need a shorter threshold for checkout endpoints.' },
      ],
    })
    const feed = buildSummaryFeed(room)
    // e1 + e2 collapse into one burst anchored at e2.
    expect(feed[0]).toMatchObject({ id: 'e2', count: 2, entryIds: ['e1', 'e2'], tag: '2 notes', needsModel: true })
    expect(feed[0]!.fallback).toContain('(+1 earlier)')
    // Agenda is summarized deterministically with zero model need.
    const agendaItem = feed.find(item => item.id === 'e4')!
    expect(agendaItem.needsModel).toBe(false)
    expect(agendaItem.fallback).toContain('Set 2 topics: Canary window; Rollback trigger.')
    // Objection strips markdown and carries warn tone.
    const objItem = feed.find(item => item.id === 'e6')!
    expect(objItem.tag).toBe('Objection')
    expect(objItem.tagTone).toBe('warn')
    expect(objItem.fallback).not.toContain('**')
    // Votes strip duplicate "Yes: Yes." / "No: No —" prefixes and carry ok/bad badges.
    const yesVote = feed.find(item => item.id === 'e7')!
    expect(yesVote.tag).toBe('Yes')
    expect(yesVote.tagTone).toBe('ok')
    expect(yesVote.fallback.startsWith('Protects production')).toBe(true)
    const noVote = feed.find(item => item.id === 'e8')!
    expect(noVote.tag).toBe('No')
    expect(noVote.tagTone).toBe('bad')
    expect(noVote.fallback.startsWith('we need a shorter')).toBe(true)
  })

  test('computes accurate deterministic right-now state across phases and rejects stale AI summary after terminal transition', () => {
    const inviting = deterministicRightNow(makeRoom({
      status: 'inviting',
      topics: [],
      motions: [],
      members: makeRoom().members.map((m, i) => ({ ...m, status: i === 0 ? 'joined' : 'invited' })),
    }))
    expect(inviting.stage).toBe('1/3 joined')
    expect(inviting.text).toContain('Waiting on Bo, Cy')

    const debating = deterministicRightNow(makeRoom())
    expect(debating.stage).toBe('Topic 2/2 · Debating')
    expect(debating.text).toContain('1 objection')

    const voting = deterministicRightNow(makeRoom({
      motions: makeRoom().motions.map(m => m.id === 'P2' ? { ...m, status: 'voting', votes: [{ by: ids[0], yes: true, reason: 'ok' }] } : m),
    }))
    expect(voting.stage).toBe('Topic 2/2 · Voting')
    expect(voting.text).toContain('1 of 3 ballots')

    // Stale AI summary from revision 6 must not override a room cancelled at revision 7.
    const stale: LiveSummary = { revision: 6, now: 'Debating Proposal 2 on Rollback trigger.', entries: {} }
    const cancelled = makeRoom({ status: 'cancelled', revision: 7 })
    const resolved = resolveRightNow(cancelled, stale)
    expect(resolved.ai).toBe(false)
    expect(resolved.stage).toBe('Cancelled')
    expect(resolved.text).toContain('stopped early')

    // Live room with fresh AI summary uses the AI `now` text.
    const liveResolved = resolveRightNow(makeRoom(), stale)
    expect(liveResolved.ai).toBe(true)
    expect(liveResolved.text).toBe('Debating Proposal 2 on Rollback trigger.')
  })

  test('sanitizes Fast-tier JSON strictly, dropping unrequested IDs and markdown', () => {
    const allowed = new Set(['e5', 'e6'])
    const parsed = sanitizeModelSummary(
      'Here is JSON:\n{"now":"**Debating** `P2` on rollback speed.","items":{"e5":"Auto-rollback at 1% over 5m.","e6":"Wants 0.5% over 2m instead.","injected":"Bad"}}',
      allowed,
    )
    expect(parsed).toEqual({
      now: 'Debating P2 on rollback speed.',
      items: { e5: 'Auto-rollback at 1% over 5m.', e6: 'Wants 0.5% over 2m instead.' },
    })
    expect(sanitizeModelSummary('not json at all', allowed)).toBeNull()
  })

  test('summaryContentKey ignores working log heartbeats', () => {
    const base = makeRoom()
    const withLogs = makeRoom({
      revision: base.revision + 2,
      entries: [
        ...base.entries,
        { id: 'l1', at: 1_700_000_070_000, by: 'system', agent: ids[0], working: true, kind: 'log', text: 'Thinking…' },
        { id: 'l2', at: 1_700_000_075_000, by: 'system', agent: ids[0], working: false, kind: 'log', text: 'Done' },
      ],
    })
    expect(summaryContentKey(withLogs)).toBe(summaryContentKey(base))
  })
})

describe('LiveSummarizer coalescing, call counts, persistence and lifecycle', () => {
  test('coalesces bursts into one call, ignores log heartbeats, enforces single-flight, and runs at most one follow-up', async () => {
    const calls: { prompt: string; signal?: AbortSignal }[] = []
    let active = 0
    let maxActive = 0
    const firstPass = Promise.withResolvers<string>()
    const ask: FastAsk = async ({ prompt, signal }) => {
      calls.push({ prompt, signal })
      active++
      maxActive = Math.max(maxActive, active)
      try {
        if (calls.length === 1) return await firstPass.promise
        return JSON.stringify({
          now: 'Topic 2: Bo revised P2 after Cy objected.',
          items: { e7: 'Lowered rollback trigger to 0.5% over 2 minutes.' },
        })
      } finally {
        active--
      }
    }
    const updates: number[] = []
    const summarizer = new LiveSummarizer({ ask, debounceMs: 25 })
    summarizer.subscribe(() => updates.push(Date.now()))

    try {
      const room = makeRoom()
      // Rapid burst of 4 updates + 5 log heartbeats within debounce window -> 1 single pass.
      summarizer.notify(makeRoom({ revision: 3, entries: room.entries.slice(0, 3) }))
      summarizer.notify(makeRoom({ revision: 4, entries: room.entries.slice(0, 4) }))
      summarizer.notify(makeRoom({ revision: 5, entries: room.entries.slice(0, 5) }))
      summarizer.notify(room)
      for (let i = 0; i < 5; i++) {
        summarizer.notify(makeRoom({
          revision: room.revision + i + 1,
          entries: [...room.entries, { id: `log-${i}`, at: 1_700_000_061_000 + i, by: 'system', agent: ids[0], working: i % 2 === 0, kind: 'log', text: 'Working' }],
        }))
      }
      await waitUntil(() => calls.length === 1)
      expect(summarizer.get(room.id)?.updating).toBe(true)

      // While pass #1 is running, push 2 more messages -> must NOT launch a concurrent pass.
      const roomRev7 = makeRoom({
        revision: 7,
        entries: [...room.entries, { id: 'e7', at: 1_700_000_070_000, by: ids[1], kind: 'say', motion: 'P2', topic: 'T2', text: 'I agree to tighten the rollback threshold to 0.5% error rate over 2 minutes with automated traffic draining and on-call paging.' }],
      })
      summarizer.notify(roomRev7)
      await waitMs(40)
      expect(calls.length).toBe(1)
      expect(maxActive).toBe(1)

      // Complete pass #1 -> saves pass #1 and schedules exactly 1 follow-up for rev 7.
      firstPass.resolve(JSON.stringify({
        now: 'Topic 2: Cy objected to P2 threshold.',
        items: { e2: 'Pinned SLO targets and Q3 rollback data.', e6: 'Wants 0.5% over 2m instead of 1% over 5m.' },
      }))
      await waitUntil(() => calls.length === 2 && !summarizer.get(room.id)?.updating)
      expect(maxActive).toBe(1)

      const summary = summarizer.get(room.id)!
      expect(summary.now).toBe('Topic 2: Bo revised P2 after Cy objected.')
      expect(summary.entries.e2).toBe('Pinned SLO targets and Q3 rollback data.')
      expect(summary.entries.e6).toBe('Wants 0.5% over 2m instead of 1% over 5m.')
      expect(summary.entries.e7).toBe('Lowered rollback trigger to 0.5% over 2 minutes.')
      expect(summary.updating).toBeUndefined()

      // More log heartbeats after completion trigger ZERO additional calls.
      summarizer.notify(makeRoom({
        revision: 9,
        entries: [...roomRev7.entries, { id: 'log-after', at: 1_700_000_090_000, by: 'system', agent: ids[2], working: true, kind: 'log', text: 'Voting…' }],
      }))
      await waitMs(50)
      expect(calls.length).toBe(2)
      expect(updates.length).toBeGreaterThanOrEqual(2)
    } finally {
      summarizer.close()
    }
  })

  test('does not retry a failed or null pass until new content arrives, and skips untracked archived rooms', async () => {
    let calls = 0
    const ask: FastAsk = async () => {
      calls++
      if (calls === 1) throw Error('Fast model busy')
      return JSON.stringify({ now: 'Fresh summary after new turn.', items: {} })
    }
    const summarizer = new LiveSummarizer({ ask, debounceMs: 10 })
    try {
      // Untracked archived room triggers 0 calls.
      summarizer.notify(makeRoom({ id: 'archive-1', status: 'completed' }))
      await waitMs(35)
      expect(calls).toBe(0)

      const room = makeRoom()
      summarizer.notify(room)
      await waitUntil(() => calls === 1 && !summarizer.get(room.id)?.updating)
      // Same room notified again -> 0 retries.
      summarizer.notify(room)
      await waitMs(35)
      expect(calls).toBe(1)

      // Genuine new message unlocks a fresh pass.
      const next = makeRoom({
        revision: room.revision + 1,
        entries: [...room.entries, { id: 'e7', at: 1_700_000_070_000, by: ids[0], kind: 'say', motion: 'P2', topic: 'T2', text: 'Looks good to me.' }],
      })
      summarizer.notify(next)
      await waitUntil(() => calls === 2 && !summarizer.get(room.id)?.updating)
      expect(summarizer.get(room.id)?.now).toBe('Fresh summary after new turn.')
    } finally {
      summarizer.close()
    }
  })

  test('persists summaries at 0o600, avoids redundant calls after restart, and permanently erases on forget even mid-flight', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'live-summary-'))
    const path = join(dir, 'live-summaries.json')
    try {
      let calls = 0
      const ask: FastAsk = async () => {
        calls++
        return JSON.stringify({ now: 'Saved across restart.', items: { e6: 'Shorter 2m rollback window.' } })
      }
      const first = new LiveSummarizer({ path, ask, debounceMs: 10 })
      const room = makeRoom()
      first.notify(room)
      await waitUntil(() => first.get(room.id)?.now === 'Saved across restart.')
      expect(existsSync(path)).toBe(true)
      expect(statSync(path).mode & 0o777).toBe(0o600)
      first.close()

      // Reload from disk: notifying the same state or extra logs triggers 0 calls.
      let reloadCalls = 0
      const gate = Promise.withResolvers<string>()
      let aborted = false
      const second = new LiveSummarizer({
        path,
        debounceMs: 10,
        ask: async ({ signal }) => {
          reloadCalls++
          signal?.addEventListener('abort', () => { aborted = true }, { once: true })
          return gate.promise
        },
      })
      expect(second.get(room.id)?.now).toBe('Saved across restart.')
      expect(itemSummaryText(buildSummaryFeed(room).find(i => i.id === 'e6')!, second.get(room.id))).toBe('Shorter 2m rollback window.')
      second.notify(makeRoom({
        revision: room.revision + 1,
        entries: [...room.entries, { id: 'log-restart', at: 1_700_000_080_000, by: 'system', agent: ids[0], working: true, kind: 'log', text: 'Working' }],
      }))
      await waitMs(40)
      expect(reloadCalls).toBe(0)

      // Start an in-flight pass on a new turn, then forget the room before it resolves.
      second.notify(makeRoom({
        revision: room.revision + 1,
        entries: [...room.entries, { id: 'e7', at: 1_700_000_090_000, by: ids[1], kind: 'say', text: 'New message.' }],
      }))
      await waitUntil(() => reloadCalls === 1)
      second.forget(room.id)
      expect(aborted).toBe(true)
      expect(second.get(room.id)).toBeUndefined()
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({})

      // Even if the aborted promise resolves late, it must never resurrect the deleted room.
      gate.resolve(JSON.stringify({ now: 'Ghost write!', items: {} }))
      await waitMs(30)
      expect(second.get(room.id)).toBeUndefined()
      expect(JSON.parse(readFileSync(path, 'utf8'))).toEqual({})
      second.close()

      // Corrupt cache file is moved aside without crashing startup.
      writeFileSync(path, '{corrupt', { mode: 0o600 })
      const recovered = new LiveSummarizer({ path })
      expect(existsSync(`${path}.unreadable`)).toBe(true)
      recovered.close()
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('Coordinator and host integration for liveSummary', () => {
  test('watch delivers liveSummary updates and delete removes persisted summary', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'cr-summary-host-'))
    const db = join(dir, 'rooms.sqlite')
    const cache = join(dir, 'live-summaries.json')
    const members: ConferenceMember[] = ids.map((id, i) => ({
      id, name: people[i]!, project: '', engine: 'pi', model: 'test', effort: 'low', state: 'waiting', percent: 0, turns: 1,
    }))
    const access: ConferenceAgents = {
      list: () => members,
      subscribe: () => () => {},
      send: (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
      facilitate: async () => ({ text: '{}', model: 'test', effort: 'high' }),
      delegateReport: async () => {},
    }
    let askCount = 0
    const summarizer = new LiveSummarizer({
      path: cache,
      debounceMs: 10,
      ask: async () => {
        askCount++
        return JSON.stringify({ now: 'Ada shared her opening; waiting on Bo and Cy.', items: {} })
      },
    })
    const coordinator = new Coordinator(new Journal(db), { conference: access }, () => {}, { summaries: summarizer })
    try {
      const roomId = await coordinator.create({
        title: 'Live summary check', goal: 'Test summary flow', project: '', minutes: 30, web: false,
        invites: ids.map(id => ({ id, role: 'Reviewer', agenda: 'Check' })),
      })
      coordinator.act(roomId, ids[0], {
        type: 'join',
        opening: 'Ada opens with a long position statement covering rollout timing, budget constraints, and rollback criteria for every environment.',
      })
      const first = await coordinator.watch({ room: roomId })
      let latest = first
      if (!latest.liveSummary?.now) {
        const deadline = Date.now() + 2000
        while (!latest.liveSummary?.now && Date.now() < deadline) {
          latest = await coordinator.watch({ room: roomId, version: latest.version })
        }
      }
      expect(askCount).toBe(1)
      expect(latest.liveSummary?.now).toBe('Ada shared her opening; waiting on Bo and Cy.')

      await coordinator.control(roomId, { type: 'cancel', confirm: true })
      const archived = await coordinator.watch({ room: roomId })
      coordinator.remove({ room: roomId, revision: archived.room!.revision, confirm: true })
      expect(summarizer.get(roomId)).toBeUndefined()
      expect(JSON.parse(readFileSync(cache, 'utf8'))).toEqual({})
    } finally {
      await coordinator.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  test('bundled host wires context.ask into Conference Room live summaries', async () => {
    const root = mkdtempSync(join(tmpdir(), 'cr-bundled-ask-'))
    const members: ConferenceMember[] = ids.map((id, i) => ({
      id, name: people[i]!, project: '', engine: 'pi', model: 'test', effort: 'low', state: 'waiting', percent: 0, turns: 1,
    }))
    let asked = 0
    const app = await IntegrationHost.load({
      live: true,
      integrations: [{ folder: manifest.id, manifest, host }],
      hobkin: () => ({
        hobkins: {
          conference: {
            bind: (): ConferenceAgents => ({
              list: () => members,
              subscribe: () => () => {},
              send: (_, { signal }) => new Promise((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
              facilitate: async () => ({ text: '{}', model: 'test', effort: 'high' }),
              delegateReport: async () => {},
            }),
          },
        },
      }) as never,
      dataRoot: () => root,
      snapshotWork: () => undefined,
      connected: () => true,
      changed() {},
      ask: async () => {
        asked++
        return JSON.stringify({ now: 'Wired through host fast tier.', items: {} })
      },
    })
    try {
      await app.setRunning(manifest.id, true)
      const runtime = app.runtimeOption()!
      const created = await runtime.callTool('conference_room_invite', {
        title: 'Host ask check', goal: 'Check host ask', invites: ids.map(id => ({ id: 'durable:' + id, role: 'Reviewer', agenda: 'Check' })),
      }, { agent: '#main', id: 'inv-1' })
      const { room } = JSON.parse(created.text) as { room: string }
      await runtime.callTool('conference_room_join', {
        room, opening: 'Opening long enough to verify that host.ts passes context.ask into the live summarizer automatically.',
      }, { agent: `hobkin:${ids[0]}:1`, id: 'join-1' })
      await waitUntil(() => asked >= 1, 2500)
      const screen = await app.handlers()['conference-room.watch']({ room } as never) as Screen
      expect(screen.liveSummary?.now).toBe('Wired through host fast tier.')
      await app.handlers()['conference-room.control']({ room, action: { type: 'cancel', confirm: true } } as never)
    } finally {
      app.close()
      rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('LiveSummary sidebar UI', () => {
  type Page = Awaited<ReturnType<typeof mountView>>
  const browser = { ResizeObserver: class { observe() {} disconnect() {} }, HTMLDetailsElement: class {} }
  const before = Object.keys(browser).map(name => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  beforeAll(() => {
    for (const [name, value] of Object.entries(browser)) Object.defineProperty(globalThis, name, { configurable: true, value })
  })
  afterAll(() => {
    for (const [name, value] of before) {
      if (value) Object.defineProperty(globalThis, name, value)
      else Reflect.deleteProperty(globalThis, name)
    }
  })
  async function mounted(tree: () => ReactNode, run: (page: Page) => Promise<void>) {
    const page = await mountView(tree, true)
    try { await run(page) } finally { await page.unmount() }
  }

  test('defaults to Summary during a live convo, renders Right now on top and latest-first items top to bottom', () => {
    const room = makeRoom({
      entries: [
        ...makeRoom().entries,
        { id: 'l1', at: 1_700_000_065_000, by: 'system', agent: ids[1], working: true, kind: 'log', text: 'Answer objections: Rollback trigger…' },
      ],
    })
    const liveSummary: LiveSummary = {
      revision: room.revision,
      now: 'Topic 2: Bo proposed 1% over 5m; Cy objected for a faster 0.5% trigger.',
      entries: {
        e6: 'Wants 0.5% over 2m with automatic traffic drain.',
        e5: 'Proposes 1% error rollback over 5m with deploy freeze.',
        e2: 'Pinned SLO budget and Q3 rollback metrics.',
      },
    }
    const html = renderToStaticMarkup(<RoomView room={room} liveSummary={liveSummary} connected back={() => {}}/>)
    // Summary tab is selected by default while live.
    expect(html).toContain('aria-pressed="true">Summary</button>')
    // Right now appears first, followed by newest message (e6) down to older ones (e5 -> e4 -> e3 -> e2).
    const order = [
      'Right now',
      'Topic 2: Bo proposed 1% over 5m; Cy objected for a faster 0.5% trigger.',
      'Latest first',
      'Wants 0.5% over 2m with automatic traffic drain.',
      'Proposes 1% error rollback over 5m with deploy freeze.',
      'Set 2 topics: Canary window; Rollback trigger.',
      'Pinned SLO budget and Q3 rollback metrics.',
    ]
    const positions = order.map(text => html.indexOf(text))
    expect(positions).not.toContain(-1)
    expect(positions).toEqual(positions.toSorted((a, b) => a - b))
  })

  test('ConferencePage passes screen.liveSummary into RoomView and sidebar clicks navigate to topics and entries', async () => {
    const room = makeRoom()
    const liveSummary: LiveSummary = {
      revision: room.revision,
      now: 'Live AI headline right now.',
      entries: { e6: 'Tighten rollback to 0.5% over 2m.' },
    }
    const watch: Watch = async (id, version) => {
      if (version) return new Promise<Screen>(() => {})
      return {
        version: 'v1',
        agents: [],
        rooms: [room],
        ...(id ? { room, liveSummary } : {}),
      }
    }
    await mounted(() => <ConferencePage watch={watch} erase={async () => {}}/>, async page => {
      const openButton = page.container.querySelectorAll('button').find(b => b.textContent.includes('Release strategy'))!
      await page.change(() => openButton.click())
      expect(page.container.textContent).toContain('Live AI headline right now.')
      expect(page.container.textContent).toContain('Tighten rollback to 0.5% over 2m.')
      // Clicking the current topic link in Right now switches to Topics tab.
      const topicBtn = page.container.querySelectorAll('button').find(b => b.textContent === 'Rollback trigger')!
      await page.change(() => topicBtn.click())
      expect(page.container.textContent).toContain('1 of 2 settled')
      // Clicking Summary returns to the live summary cleanly.
      const summaryTab = page.container.querySelectorAll('button').find(b => b.textContent === 'Summary')!
      await page.change(() => summaryTab.click())
      expect(page.container.textContent).toContain('Latest first')
    })
  })
})
