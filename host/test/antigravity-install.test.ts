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

test('parseAcpModels prefers clean base models from configOptions and computes exact per-model efforts', () => {
  const models = parseAcpModels({
    configOptions: [
      {
        id: 'model',
        currentValue: 'gemini-4-neon',
        options: [
          { value: 'gemini-4-neon', name: 'Gemini 4 Neon' },
          { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' },
          { value: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
          { value: 'claude-opus-5-5', name: 'Claude Opus 5.5' },
          { value: 'new-unverified-model', name: 'New Model' },
        ],
      },
      {
        id: 'thought_level',
        currentValue: 'xhigh',
        options: [{ value: 'low' }, { value: 'medium' }, { value: 'high' }, { value: 'xhigh' }],
      },
    ],
    models: {
      currentModelId: 'gemini-4-neon-xhigh',
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
        { modelId: 'gemini-4-neon-medium', name: 'Gemini 4 Neon (Medium)' },
        { modelId: 'gemini-4-neon-high', name: 'Gemini 4 Neon (High)' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
        { modelId: 'gemini-4-carbon-low', name: 'Gemini 4 Carbon (Low)' },
        { modelId: 'gemini-4-carbon-medium', name: 'Gemini 4 Carbon (Medium)' },
        { modelId: 'gemini-4-carbon-high', name: 'Gemini 4 Carbon (High)' },
        { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
        { modelId: 'claude-opus-5-5-low', name: 'Claude Opus 5.5 (Low)' },
        { modelId: 'claude-opus-5-5-medium', name: 'Claude Opus 5.5 (Medium)' },
        { modelId: 'claude-opus-5-5-high', name: 'Claude Opus 5.5 (High)' },
      ],
    },
  })
  assert.deepEqual(models, [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'], explicitEfforts: ['low', 'medium', 'high', 'xhigh'] },
    { id: 'gemini-4-carbon', name: 'Gemini 4 Carbon', efforts: ['low', 'medium', 'high'], explicitEfforts: ['low', 'medium', 'high'] },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', efforts: [] },
    { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', efforts: ['low', 'medium', 'high'], explicitEfforts: ['low', 'medium', 'high'] },
    { id: 'new-unverified-model', name: 'New Model', efforts: ['low', 'medium', 'high', 'xhigh'] },
  ])
})

test('parseAcpModels deduplicates suffixed availableModels when configOptions[model] is absent', () => {
  const models = parseAcpModels({
    models: {
      availableModels: [
        { modelId: 'gemini-4-neon-low', name: 'Gemini 4 Neon (Low)' },
        { modelId: 'gemini-4-neon-xhigh', name: 'Gemini 4 Neon (XHigh)' },
        { modelId: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)' },
      ],
    },
  })
  assert.deepEqual(models, [
    { id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'xhigh'] },
    { id: 'gemini-pro-orchestrator-neon', name: 'Orchestrator (Neon)', efforts: [] },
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
