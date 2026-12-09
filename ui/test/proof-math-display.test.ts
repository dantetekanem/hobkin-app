import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mock } from 'bun:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ProofRun } from '#shared/protocol/proofs.ts'
import { sampleRun } from '../src/features/proofs/sample.ts'
import { keptOf, useProofMemory } from '../src/features/proofs/kept.ts'
import { selectMathStep } from '../src/features/proofs/math/drive-selection.ts'
import { applyMathDisplay, mathDisplayShown, type MathDisplayOptions } from '../src/features/proofs/math/drive-display.ts'

mock.module('@/app/theme.ts', () => ({ useTheme: () => 'light' }))
const { MathView } = await import('../src/features/proofs/math/MathView.tsx')

interface NodeFixture {
  attrs: Record<string, string>
  dataset: Record<string, string>
  disabled: boolean
  textContent: string
  getAttribute(name: string): string | null
  querySelector(selector: string): NodeFixture | null
  querySelectorAll(selector: string): NodeFixture[]
}

/** A tiny inert native fixture backed by the tags MathView actually rendered; it does not emulate layout or events. */
function renderedMath(markup: string): { root: HTMLElement; mounted: HTMLElement | null } {
  const nodes: NodeFixture[] = []
  for (const match of markup.matchAll(/<([a-z][\w-]*)\b([^>]*)>/g)) {
    const attrs = Object.fromEntries([...match[2]!.matchAll(/([\w-]+)="([^"]*)"/g)].map((attribute) => [attribute[1]!, attribute[2]!]))
    const text = attrs.role === 'radio' || attrs['aria-expanded'] !== undefined
      ? markup.slice(match.index! + match[0].length).match(/^[\s\S]*?<\/button>/)?.[0]?.replace(/<[^>]*>/g, '').trim() ?? ''
      : ''
    const node: NodeFixture = {
      attrs,
      dataset: attrs['data-math-run'] ? { mathRun: attrs['data-math-run'] } : {},
      disabled: attrs.disabled !== undefined,
      textContent: text,
      getAttribute(name) { return this.attrs[name] ?? null },
      querySelector(selector) {
        const mode = selector.match(/\[data-value="([^"]+)"\]/)?.[1]
        if (mode) {
          if (!nodes.some((candidate) => candidate.attrs.role === 'radiogroup' && candidate.attrs['aria-label'] === 'How to read it')) return null
          return nodes.find((candidate) => candidate.attrs.role === 'radio' && candidate.attrs['data-value'] === mode) ?? null
        }
        return null
      },
      querySelectorAll(selector) {
        return selector === 'button[aria-expanded]'
          ? nodes.filter((candidate) => candidate.attrs['aria-expanded'] !== undefined)
          : []
      },
    }
    nodes.push(node)
  }
  const found = nodes.filter((node) => node.attrs['data-math-run'] !== undefined)
  const root = {
    querySelectorAll: (selector: string) => selector === '[data-math-run]' ? found : [],
  } as unknown as HTMLElement
  return { root, mounted: found.length === 1 ? found[0] as unknown as HTMLElement : null }
}

function paint(run: ProofRun): { markup: string; root: HTMLElement; mounted: HTMLElement | null } {
  const initialRuns = useProofMemory.getInitialState().runs
  initialRuns[run.id] = keptOf(run.id)
  try {
    const markup = renderToStaticMarkup(createElement(MathView, { run, complete: true }))
    return { markup, ...renderedMath(markup) }
  } finally {
    delete initialRuns[run.id]
  }
}

test('native math display applies only available controls and confirms the exact rendered run', () => {
  useProofMemory.setState({ runs: {}, siblings: [] }, true)
  const run = { ...sampleRun('proofFails'), id: '20261120-103000-workitem-ab12' }
  const all: MathDisplayOptions = { mode: 'both', steps: 'all' }
  assert.equal(applyMathDisplay(run, all), true)
  assert.equal(keptOf(run.id).math.mode, 'both')
  assert.equal(keptOf(run.id).math.all, true)
  let rendered = paint(run)
  assert.ok(rendered.markup.includes('aria-checked="true" data-value="both"'))
  assert.ok(rendered.markup.includes('aria-expanded="true"'))
  assert.equal(mathDisplayShown(rendered.root, run, all), rendered.mounted)

  // A chosen deeper step stays rendered when the proof tree is folded back to fewer rows.
  assert.equal(selectMathStep(run, 5), true)
  const selected = { step: keptOf(run.id).math.step, block: keptOf(run.id).math.block }
  const fewer: MathDisplayOptions = { mode: 'words', steps: 'fewer' }
  assert.equal(applyMathDisplay(run, fewer), true)
  assert.equal(keptOf(run.id).math.step, selected.step)
  assert.equal(keptOf(run.id).math.block, selected.block)
  rendered = paint(run)
  assert.ok(rendered.markup.includes('aria-checked="true" data-value="words"'))
  assert.ok(rendered.markup.includes('aria-expanded="false"'))
  assert.ok(rendered.markup.includes('data-proof-step="4"'))
  assert.equal(mathDisplayShown(rendered.root, run, fewer), rendered.mounted)
  assert.equal(mathDisplayShown(rendered.root, run, { mode: 'math', steps: 'fewer' }), null)
  const untouched: MathDisplayOptions = { mode: null, steps: null }
  assert.equal(applyMathDisplay(run, untouched), true)
  assert.equal(mathDisplayShown(rendered.root, run, untouched), rendered.mounted)

  const otherRun = { ...run, id: '20261120-103001-other-cd34' }
  assert.equal(mathDisplayShown(rendered.root, otherRun, fewer), null)
  assert.equal(mathDisplayShown(rendered.root, { ...run, id: run.id + '-missing' }, fewer), null)

  const noDefinitions = { ...run, id: '20261120-103002-no-defs-ef56', definitions: [] }
  assert.equal(applyMathDisplay(noDefinitions, { mode: 'words', steps: null }), false)
  const noFold = {
    ...run,
    id: '20261120-103003-no-fold-gh78',
    proof: { strict: true, obligations: [{ id: '1', label: 'Only', depth: 1, status: 'proved' as const }] },
  }
  assert.equal(applyMathDisplay(noFold, { mode: null, steps: 'all' }), false)
  assert.equal(applyMathDisplay(noFold, { mode: 'both', steps: 'all' }), false)
})
