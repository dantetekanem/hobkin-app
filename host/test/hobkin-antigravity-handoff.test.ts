import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { AntigravityModelOption } from '#shared/protocol/antigravity.ts'
import { runCommand } from '../src/commands.ts'
import { hobkinHandlers } from '../src/hobkins.ts'

const id = 'a1b2c3d4'
const fromRun = `hobkin:${id}:1`
const windowHooks = {
  from: 'window' as const,
  before: async () => { throw Error('window-only handoff must not reach integration hooks') },
  after: () => { throw Error('window-only handoff outcome must not reach integration hooks') },
}

function seat({
  missing = null as string | null,
  models = [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] }] as AntigravityModelOption[],
  offer = { reason: 'google-ai-ultra-allowance' as const, model: 'gemini-4-neon', effort: 'xhigh' as const },
  supported = true,
} = {}) {
  const calls: Array<[string, { fromRun: string; model?: string; effort?: string }]> = []
  const runtime = {
    read: async () => ({
      hobkin: { id, title: 'Test', cwd: '/tmp', engine: { kind: 'pi', model: 'google-ai-ultra/gemini-4-neon', effort: 'xhigh' }, state: 'waiting', turns: 1, run: null, last: null, waiting: null, createdAt: '2026-12-12T00:00:00Z' },
      turns: [{ n: 1, run: fromRun, asked: 'Fix footer', askedAt: '2026-12-12T00:00:00Z', status: 'failed', reply: null, error: 'Allowance reached', endedAt: '2026-12-12T00:00:01Z', antigravityHandoff: offer }],
    }),
    ...(supported
      ? {
          handoffToAntigravity: async (target: string, args: { fromRun: string; model?: string; effort?: string }) => {
            calls.push([target, args])
            return {
              id: target,
              run: `hobkin:${target}:2`,
              engine: { kind: 'antigravity' as const, ...(args.model ? { model: args.model } : {}), ...(args.effort ? { effort: args.effort } : {}) },
            }
          },
        }
      : {}),
  }
  const handlers = hobkinHandlers({
    app: () => ({ hobkins: runtime as never }),
    claudeMissing: async () => null,
    antigravityMissing: async () => missing,
    antigravityModels: async () => models,
    modelProblem: () => null,
  })
  return { handlers, calls }
}

test('hobkin.handoffAntigravity is window-only and resolves live Antigravity models and efforts', async () => {
  const { handlers, calls } = seat()

  // Non-window callers are refused without invoking hooks or runtime.
  assert.equal((await runCommand(handlers, 'hobkin.handoffAntigravity', { id, fromRun })).ok, false)
  assert.equal((await runCommand(handlers, 'hobkin.handoffAntigravity', { id, fromRun }, { ...windowHooks, from: 'hobkin' })).ok, false)
  assert.equal(calls.length, 0)

  // Window caller matches exact model and effort against live Antigravity models.
  const ok = await runCommand(handlers, 'hobkin.handoffAntigravity', { id, fromRun, model: 'gemini-4-neon', effort: 'xhigh' }, windowHooks)
  assert.deepEqual(ok, {
    ok: true,
    value: { id, run: `hobkin:${id}:2`, engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } },
  })
  assert.deepEqual(calls[0], [id, { fromRun, model: 'gemini-4-neon', effort: 'xhigh' }])

  // Omitting model/effort reads the failed turn's offer and resolves it.
  const fromOffer = await runCommand(handlers, 'hobkin.handoffAntigravity', { id, fromRun }, windowHooks)
  assert.deepEqual(fromOffer, {
    ok: true,
    value: { id, run: `hobkin:${id}:2`, engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } },
  })

  // Extra fields are rejected by schema.
  assert.equal((await runCommand(handlers, 'hobkin.handoffAntigravity', { id, fromRun, extra: true }, windowHooks)).ok, false)
})

test('hobkin.handoffAntigravity clamps unsupported efforts, falls back for absent models, and refuses missing agy', async () => {
  const limited = seat({
    models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high'] }],
  })
  const clamped = await runCommand(limited.handlers, 'hobkin.handoffAntigravity', { id, fromRun, model: 'gemini-4-neon', effort: 'xhigh' }, windowHooks)
  assert.deepEqual(clamped, {
    ok: true,
    value: { id, run: `hobkin:${id}:2`, engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'default' } },
  })

  const absentModel = seat({
    models: [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: ['high'] }],
  })
  const fallback = await runCommand(absentModel.handlers, 'hobkin.handoffAntigravity', { id, fromRun, model: 'gemini-4-neon', effort: 'xhigh' }, windowHooks)
  assert.deepEqual(fallback, {
    ok: true,
    value: { id, run: `hobkin:${id}:2`, engine: { kind: 'antigravity', model: 'default', effort: 'default' } },
  })

  const missingAgy = seat({ missing: 'Antigravity CLI is not installed on this Mac.' })
  const refused = await runCommand(missingAgy.handlers, 'hobkin.handoffAntigravity', { id, fromRun }, windowHooks)
  assert.equal(refused.ok, false)
  if (!refused.ok) assert.match(refused.error.message, /not installed/)

  const oldRuntime = seat({ supported: false })
  const old = await runCommand(oldRuntime.handlers, 'hobkin.handoffAntigravity', { id, fromRun }, windowHooks)
  assert.equal(old.ok, false)
})
