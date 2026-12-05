import assert from 'node:assert/strict'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { antigravityStatus, clearAntigravityStatusCache, findAgy, parseAcpModels, parseUsageJson } from '../src/antigravity/install.ts'

test('findAgy locates executable on PATH and ignores non-executable files', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-agy-find-'))
  try {
    const bin = join(dir, 'agy')
    writeFileSync(bin, '#!/bin/sh\necho 1.5.25\n')
    chmodSync(bin, 0o644)
    assert.equal(findAgy({ path: dir, home: dir, places: [] }), null)

    chmodSync(bin, 0o755)
    assert.equal(findAgy({ path: dir, home: dir, places: [] }), bin)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('parseUsageJson normalizes quota groups and drops epoch zero reset times', () => {
  const parsed = parseUsageJson(
    JSON.stringify({
      status: 'SUCCESS',
      command: {
        data: {
          groups: [
            {
              name: 'Gemini',
              description: 'Gemini models',
              buckets: [
                { id: 'g1', name: '5h', window: '5h', remaining_fraction: 0.85, reset_time: '2026-12-06T00:00:00Z' },
                { id: 'g2', name: 'weekly', window: '7d', remaining_fraction: 1.4, reset_time: '1970-01-01T00:00:00Z' },
                { id: 'g3', name: 'empty', window: '5h', remaining_fraction: -0.2, reset_time: '' },
              ],
            },
          ],
        },
      },
    }),
  )
  assert.equal(parsed.signedIn, true)
  assert.equal(parsed.groups.length, 1)
  assert.equal(parsed.groups[0]!.name, 'Gemini')
  assert.deepEqual(parsed.groups[0]!.buckets, [
    { id: 'g1', name: '5h', window: '5h', remainingFraction: 0.85, resetTime: '2026-12-06T00:00:00Z' },
    { id: 'g2', name: 'weekly', window: '7d', remainingFraction: 1, resetTime: null },
    { id: 'g3', name: 'empty', window: '5h', remainingFraction: 0, resetTime: null },
  ])
  assert.deepEqual(parseUsageJson('not-json'), { signedIn: null, groups: [] })
  assert.deepEqual(parseUsageJson(JSON.stringify({ status: 'ERROR', response: 'Not signed in: login required' })), {
    signedIn: false,
    groups: [],
  })
})

test('parseAcpModels extracts base slugs, efforts, and effort-less orchestrator models', () => {
  const models = parseAcpModels({
    configOptions: [
      {
        id: 'thought_level',
        options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'max' }],
      },
    ],
    models: {
      availableModels: [
        { modelId: 'gemini-4-neon', name: 'Gemini 4 Neon' },
        { modelId: 'antigravity-orchestrator', name: 'Antigravity Orchestrator' },
      ],
    },
  })
  assert.deepEqual(models, [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'max'] },
    { id: 'antigravity-orchestrator', name: 'Antigravity Orchestrator', efforts: [] },
  ])
})

test('antigravityStatus reports missing, signed-in, and signed-out states', async () => {
  clearAntigravityStatusCache()
  const missing = await antigravityStatus({ find: () => null, fresh: true })
  assert.deepEqual(missing, { installed: false, version: null, signedIn: null, plan: null, models: [], quota: [] })

  const signedIn = await antigravityStatus({
    find: () => '/fake/agy',
    fresh: true,
    run: (_bin, args, _opts, done) => {
      if (args[0] === '--version') return done(null, 'agy 1.5.25\n', '')
      if (args[0] === 'usage') {
        return done(
          null,
          JSON.stringify({
            status: 'SUCCESS',
            command: { data: { groups: [{ name: 'Pro', buckets: [{ id: 'a', name: '5h', window: '5h', remaining_fraction: 0.9, reset_time: null }] }] } },
          }),
          '',
        )
      }
      done(Error('unexpected'), '', '')
    },
    probeAcp: async () => ({
      signedIn: true,
      plan: 'Google AI Ultra',
      models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high'] }],
    }),
  })
  assert.equal(signedIn.installed, true)
  assert.equal(signedIn.version, '1.5.25')
  assert.equal(signedIn.signedIn, true)
  assert.equal(signedIn.plan, 'Google AI Ultra')
  assert.equal(signedIn.models.length, 1)
  assert.equal(signedIn.quota.length, 1)

  const signedOut = await antigravityStatus({
    find: () => '/fake/agy',
    fresh: true,
    run: (_bin, args, _opts, done) => {
      if (args[0] === '--version') return done(null, '1.5.25\n', '')
      return done(null, JSON.stringify({ status: 'ERROR', response: 'Not signed in' }), '')
    },
    probeAcp: async () => ({ signedIn: false, plan: null, models: [] }),
  })
  assert.equal(signedOut.installed, true)
  assert.equal(signedOut.signedIn, false)
})
