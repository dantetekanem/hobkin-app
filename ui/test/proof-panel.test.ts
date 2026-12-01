import assert from 'node:assert/strict'
import { mock } from 'bun:test'
import { test } from 'node:test'

import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

mock.module('@/app/theme.ts', () => ({ useTheme: () => 'light' }))
const { ProofPanel } = await import('../src/features/proofs/ProofPanel.tsx')

const ignore = () => {}
const SIBLINGS = ['sample-holds', 'sample-proofFails', 'sample-proved']
const panel = (more: Record<string, unknown>) => renderToStaticMarkup(createElement(ProofPanel, { run: 'sample-proofFails', siblings: SIBLINGS, onClose: ignore, onExpand: ignore, ...more }))

test('a closed panel mounts nothing', () => {
  assert.equal(panel({ open: false }), '')
})

test("an open panel's heading names the model, how it stands and which of how many, with its expand and close buttons", () => {
  const html = panel({ layout: 'tabs' })
  assert.match(html, /data-proof-panel/)
  assert.match(html, />WorkItem</)
  assert.match(html, /Found a counterexample/)
  assert.match(html, /Model 2 of 3/)
  assert.match(html, /Breaks at step 6 · 1 of 17 steps fails/)
  assert.match(html, /aria-label="Open the full page"/)
  assert.match(html, /aria-label="Close the proof"/)
})

test('a panel narrower than 1,100 pixels shows tabs, and a wider one shows what the run found over the check and the proof', () => {
  const tabs = panel({ layout: 'tabs' })
  assert.match(tabs, /role="tablist"/)
  assert.match(tabs, /id="proof-panel-tab-run"/)

  const side = panel({ layout: 'side' })
  assert.doesNotMatch(side, /role="tablist"/)
  assert.match(side, /aria-label="Result"/)
  assert.match(side, /data-proof-zone="graph"/)
  assert.match(side, /aria-label="The proof"/)
})
