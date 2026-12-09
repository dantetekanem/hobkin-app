import { test } from 'node:test'
import assert from 'node:assert/strict'
import { endedRun, proofOwner, rememberEnded } from '../src/features/proofs/ended-runs.ts'
import { sampleRun } from '../src/features/proofs/sample.ts'

test('same proof id cannot recover an ended run from another home or owner epoch', () => {
  const run={...sampleRun('broken'),id:'20261120-103000-same-id-ab12'}
  const first=proofOwner('/test/one',1), second=proofOwner('/test/two',1), later=proofOwner('/test/one',2)
  rememberEnded(first,run)
  assert.equal(endedRun(first,run.id),run)
  assert.equal(endedRun(second,run.id),undefined)
  assert.equal(endedRun(later,run.id),undefined)
  const sameId={...sampleRun('holds'),id:run.id}
  rememberEnded(second,sameId)
  assert.equal(endedRun(first,run.id),run)
  assert.equal(endedRun(second,run.id),sameId)
  rememberEnded(later,{...run,outcome:'checking'})
  assert.equal(endedRun(later,run.id),undefined)
})
