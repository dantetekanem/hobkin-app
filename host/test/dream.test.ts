import { describe, expect, test } from 'bun:test'
import { dreamHandlers } from '../src/dream.ts'
import { DEFAULT_DREAM_SETTINGS, type DreamStatus } from '#shared/protocol/dream.ts'
import { needsOf } from '../../ui/src/features/notifications/rules.ts'
import { dreamWakeOf } from '../../ui/src/features/schedules/wake.ts'
import type { HobkinSummary } from '#shared/protocol/hobkins.ts'

function sampleStatus(overrides: Partial<DreamStatus> = {}): DreamStatus {
  return {
    settings: DEFAULT_DREAM_SETTINGS,
    running: false,
    mode: null,
    phase: null,
    progress: null,
    foundationCompleted: false,
    foundationCompletedAt: null,
    lastDreamAt: null,
    lastDreamId: null,
    lastSummary: null,
    canUndo: false,
    compiledRoutines: 0,
    pendingRecalibration: null,
    openRecalibrationHobkinId: null,
    lastError: null,
    ...overrides,
  }
}

describe('host dream handlers & recalibration notification reach', () => {
  test('dream.read, dream.set, dream.run, and dream.undo forward to Hobkin runtime and trigger refresh', async () => {
    let refreshes = 0
    let current = sampleStatus()
    const handlers = dreamHandlers({
      app: () => ({
        runtime: { directory: '/tmp/fake-home' },
        refresh: async () => { refreshes += 1 },
      }),
      runtime: async () => ({
        readDream: () => current,
        setDream: (_root, patch) => {
          current = { ...current, settings: { ...current.settings, ...patch, sources: { ...current.settings.sources, ...patch.sources } } }
          return current
        },
        startDream: (_root, _app, opts) => ({ started: true, message: `Started ${opts?.mode ?? 'incremental'}` }),
        undoDream: (_root, dreamId) => ({ ok: true, dreamId: dreamId ?? 'dream-1', restoredRoutines: 1, undoneMemories: 2, skipped: [], message: 'Undone.' }),
      }),
    })

    expect((await handlers['dream.read']!({})).settings.enabled).toBe(false)
    expect((await handlers['dream.read']!({})).settings.autoApply).toBe(true)
    const updated = await handlers['dream.set']!({ enabled: true, tier: 'fast', autoApply: false })
    expect(updated.settings.enabled).toBe(true)
    expect(updated.settings.tier).toBe('fast')
    expect(updated.settings.autoApply).toBe(false)

    const run = await handlers['dream.run']!({ mode: 'history', days: 90 })
    expect(run.started).toBe(true)
    expect(run.message).toContain('history')

    const undone = await handlers['dream.undo']!({ dreamId: 'dream-2026-12-06-abcd1234' })
    expect(undone.ok).toBe(true)
    expect(refreshes).toBe(3)
  })

  test('Morning Recalibration durable Hobkins notify with soft reach instead of startling chime', () => {
    const base: HobkinSummary = {
      id: 'a1b2c3d4',
      title: 'Morning recalibration — 2026-12-06',
      cwd: '/tmp/home',
      engine: { kind: 'tier', tier: 'mid' },
      state: 'waiting',
      turns: 1,
      run: null,
      last: { status: 'completed', said: 'Three proposals ready to review.', at: '2026-12-06T08:30:00Z' },
      waiting: { since: '2026-12-06T08:30:00Z', seen: false },
      createdAt: '2026-12-06T08:30:00Z',
    }

    const dreamNeeds = needsOf({
      question: null,
      items: [],
      hobkins: [{ ...base, origin: 'dream' }],
      messages: [],
      now: Date.parse('2026-12-06T08:31:00Z'),
    })
    expect(dreamNeeds).toHaveLength(1)
    expect(dreamNeeds[0]?.reach).toBe('soft')

    const userNeeds = needsOf({
      question: null,
      items: [],
      hobkins: [base],
      messages: [],
      now: Date.parse('2026-12-06T08:31:00Z'),
    })
    expect(userNeeds).toHaveLength(1)
    expect(userNeeds[0]?.reach).toBe('chime')
  })

  test('dreamWakeOf parses <hobkin-dream> kickoff into a quiet collapsible wake row', () => {
    const raw = `<hobkin-dream>\n${JSON.stringify({ kind: 'recalibration', label: 'Foundation recalibration — 2026-12-06 (4 proposals)', count: 4 })}\n</hobkin-dream>`
    const parsed = dreamWakeOf(raw)
    expect(parsed).not.toBeNull()
    expect(parsed?.kind).toBe('dream')
    expect(parsed?.title).toBe('Foundation recalibration — 2026-12-06 (4 proposals)')
    expect(parsed?.language).toBe('json')
    expect(dreamWakeOf('Regular user message')).toBeNull()
  })
})
