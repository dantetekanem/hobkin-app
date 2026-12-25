import { expect, test } from 'bun:test'
import { extraPreferences } from '../src/features/settings/extra-preferences.ts'
import { useNewHobkin } from '../src/features/hobkins/store.ts'
import { useRoutines } from '../src/features/routines/store.ts'
import { useView } from '../src/app/view-store.ts'
import { useReviewOrder } from '../src/features/work/review-order.ts'

test('only live preference changes notify; neither local drafts nor arbitrary JSON can become settings', () => {
  let changes = 0
  const stop = extraPreferences.subscribe(() => changes++)
  try {
    useNewHobkin.getState().openSheet({ text: 'private', images: 0, onStarted() {} })
    useRoutines.setState({ lit: 'private routine' })
    expect(changes).toBe(0)
    useReviewOrder.getState().choose('oldest')
    expect(changes).toBe(1)
    extraPreferences.apply({ themeChoice: 'dark', conversationWidth: 608, routines: { view: 'week', groups: { daily: true, bad: true }, data: 'private' }, newHobkin: { cwd: '/project', engine: { kind: 'tier', tier: 'mid', token: 'private' }, token: 'private' }, reviewPanel: { panelPinned: true, reviews: 'private' }, approvedAt: 1000 })
    expect(useRoutines.getState().view).toBe('week')
    expect(useView.getState().conversationWidth).toBe(608)
    expect(useNewHobkin.getState().last).toEqual({ cwd: '/project', engine: { kind: 'tier', tier: 'mid' } })
    expect(useNewHobkin.getState().prompt?.text).toBe('private')
    expect(extraPreferences.read()).toEqual({ themeChoice: 'dark', conversationWidth: 608, reviewOrder: 'easiest', routines: { view: 'week', groups: { daily: true } }, newHobkin: { cwd: '/project', engine: { kind: 'tier', tier: 'mid' } }, reviewPanel: { panelPinned: true, panelShare: null, splitDiff: false, reviewMode: 'story' }, lastCompute: [] })
    extraPreferences.apply({ themeChoice: 'custom', reviewOrder: 'bad', newHobkin: { cwd: {}, engine: { kind: 'autoresearch' } }, conversationWidth: -100000 })
    expect(extraPreferences.read()).toMatchObject({ themeChoice: 'system', reviewOrder: 'easiest', newHobkin: { cwd: null, engine: null }, conversationWidth: 360 })

    // Remembered Custom (Pi) model and thinking survive ui-settings.json sync across restarts, without re-enabling Persistent.
    extraPreferences.apply({
      newHobkin: {
        cwd: '/project',
        engine: { kind: 'claude', model: 'opus', effort: 'high' },
        claude: { model: 'opus', effort: 'high' },
        pi: { model: 'google-ai-ultra/gemini-4-neon', effort: 'max', token: 'private' },
      },
    })
    expect(useNewHobkin.getState().last).toEqual({
      cwd: '/project',
      engine: { kind: 'claude', model: 'opus', effort: 'high' },
      claude: { model: 'opus', effort: 'high' },
      pi: { model: 'google-ai-ultra/gemini-4-neon', effort: 'max' },
    })
    expect(extraPreferences.read().newHobkin).toEqual({
      cwd: '/project',
      engine: { kind: 'claude', model: 'opus', effort: 'high' },
      claude: { model: 'opus', effort: 'high' },
      pi: { model: 'google-ai-ultra/gemini-4-neon', effort: 'max' },
    })
    extraPreferences.apply({
      newHobkin: {
        cwd: '/project',
        engine: { kind: 'pi', model: 'openai/gpt-6.3-astra', effort: 'persistent' },
        pi: { model: 'openai/gpt-6.3-astra', effort: 'persistent' },
      },
    })
    expect(useNewHobkin.getState().last).toEqual({
      cwd: '/project',
      engine: { kind: 'pi', model: 'openai/gpt-6.3-astra', effort: null },
      pi: { model: 'openai/gpt-6.3-astra', effort: null },
    })
  } finally { stop() }
})

test('opening a review after file hydration adopts only layout, and live layout changes flow back', async () => {
  const { bindPanelLayout } = await import('../src/features/review/state/panel-preferences.ts')
  const { createReviewMemory } = await import('../src/features/review/state/memory.ts')
  const store = createReviewMemory()
  const unsyncedNotes = { 'a-review': { entries: [], draft: null } }
  store.setState({ unsyncedNotes })
  extraPreferences.apply({ reviewPanel: { panelShare: 2, reviewMode: 'roam', reviews: { secret: 'leak' }, unsyncedNotes: {} } })
  const stop = bindPanelLayout(store)
  try {
    expect(store.getState()).toMatchObject({ panelShare: .7, reviewMode: 'roam' })
    expect(store.getState().unsyncedNotes).toBe(unsyncedNotes)
    store.getState().setSplitDiff(true)
    expect(extraPreferences.read().reviewPanel).toEqual({ panelShare: .7, reviewMode: 'roam', splitDiff: true, panelPinned: false })
    extraPreferences.apply({})
    expect(store.getState().panelShare).toBe(null)
    expect(store.getState().unsyncedNotes).toBe(unsyncedNotes)
  } finally { stop() }
})
