import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

test('sample summaries and the review consumer do not walk graphs; only the requested detail is built and kept', async () => {
  const stringify = JSON.stringify
  let graphKeys = 0
  JSON.stringify = ((...args: Parameters<typeof stringify>) => {
    const value = args[0]
    if (Array.isArray(value) && value.length === 2 && value.every((item) => item && typeof item === 'object' && 'head' in item && 'reviewed' in item)) graphKeys++
    return stringify(...args)
  }) as typeof JSON.stringify
  try {
    // This consumer formerly accessed the whole proofFails run at module startup.
    await import('../src/features/review/story/use-model-checks.ts')
    const { SAMPLE_PROOFS, SAMPLE_RUNS, SAMPLE_STARTED, SAMPLE_ELAPSED_MS, sampleRun, sampleSummary } = await import('../src/features/proofs/sample.ts')
    assert.deepEqual(SAMPLE_PROOFS.runs.map((run) => run.id), ['sample-proved', 'sample-holds', 'sample-proofFails', 'sample-broken', 'sample-checking'])
    assert.equal(graphKeys, 0, 'importing and reading summaries walks no graph')
    assert.equal(SAMPLE_RUNS.checking.graph, undefined)
    assert.equal(graphKeys, 0)

    const { useProofRun } = await import('../src/features/proofs/use-proof-run.ts')
    function Probe({ id }: { id: string | null }) {
      const shown = useProofRun(id)
      assert.equal(shown.live, false)
      assert.equal(shown.complete, true)
      assert.equal(shown.problem, null)
      return shown.run?.id ?? null
    }
    const show = (id: string | null) => renderToStaticMarkup(createElement(Probe, { id }))
    assert.equal(show('sample-holds'), 'sample-holds')
    assert.ok(graphKeys > 0)
    const afterHolds = graphKeys
    const holds = SAMPLE_RUNS.holds
    assert.equal(SAMPLE_RUNS.holds, holds)
    assert.equal(graphKeys, afterHolds, 'the same run never walks its graph again')
    assert.equal(show('sample-broken'), 'sample-broken')
    assert.ok(graphKeys > afterHolds, 'the id lookup did not already build the broken run')
    const afterBroken = graphKeys
    assert.equal(show('unknown-id'), 'sample-broken')
    assert.equal(show(null), 'sample-broken')
    assert.equal(graphKeys, afterBroken, 'the fallback uses the cached run')
    assert.ok(SAMPLE_RUNS.proved.graph)
    assert.ok(graphKeys > afterBroken, 'the id lookup did not already build the proved run')

    for (const phase of ['checking', 'broken', 'holds', 'proved', 'proofFails'] as const) {
      const run = SAMPLE_RUNS[phase]
      const summary = SAMPLE_PROOFS.runs.find(({ id }) => id === run.id)
      assert.deepEqual(sampleSummary(run), summary)
      assert.deepEqual(run, sampleRun(phase, SAMPLE_STARTED))
      assert.equal(Date.parse(run.started), SAMPLE_STARTED)
      if (phase !== 'checking') assert.equal(Date.parse(run.finished!), SAMPLE_STARTED + SAMPLE_ELAPSED_MS[phase])
    }
  } finally {
    JSON.stringify = stringify
  }
})
