import assert from 'node:assert/strict'
import { test } from 'node:test'
import { createElement } from 'react'
import type { AntigravityState } from '#shared/protocol/antigravity.ts'
import type { HobkinAntigravityHandoff } from '#shared/protocol/hobkins.ts'
import { mountView, readViews } from './view-draws.ts'

const id = 'a1b2c3d4'
const fromRun = `hobkin:${id}:1`
const handoff: HobkinAntigravityHandoff = {
  reason: 'google-ai-ultra-allowance',
  model: 'gemini-4-neon',
  effort: 'xhigh',
}

function agyState(overrides: Partial<AntigravityState['status']> = {}): AntigravityState {
  return {
    status: {
      installed: true,
      version: '1.6.0',
      signedIn: true,
      plan: 'Google AI Ultra',
      models: [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] }],
      quota: [],
      ...overrides,
    },
    settings: {
      enabled: false,
      kinds: { work: true, sessions: true, routines: true },
      model: 'default',
      effort: 'tier',
      permissions: 'auto',
      sandbox: false,
    },
  }
}

test('resolveHandoffChoice matches live Antigravity models, clamps effort, and falls back to Account default', async () => {
  const { resolveHandoffChoice } = await import('../src/features/hobkins/AntigravityHandoffOffer.tsx')
  assert.deepEqual(
    resolveHandoffChoice(handoff, [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'medium', 'high', 'xhigh'] }]),
    { model: 'gemini-4-neon', effort: 'xhigh', label: 'Gemini 4 Neon · xhigh' },
  )
  assert.deepEqual(
    resolveHandoffChoice(handoff, [{ id: 'gemini-4-neon', name: 'Gemini 4 Neon', efforts: ['low', 'high'] }]),
    { model: 'gemini-4-neon', effort: 'default', label: 'Gemini 4 Neon' },
  )
  assert.deepEqual(
    resolveHandoffChoice(handoff, [{ id: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', efforts: ['high'] }]),
    { model: 'default', effort: 'default', label: 'Account default' },
  )
})

test('AntigravityHandoffOffer triggers hobkin.handoffAntigravity on click, shows errors, and supports dismiss', async () => {
  let state: AntigravityState | null = agyState()
  const calls: unknown[][] = []
  let failNext: Error | null = null
  readViews({
    'features/settings/antigravity-store.ts': { useReadAntigravity: () => state },
    'lib/host/index.ts': {
      hostStore: { getState: () => ({ link: 'open', snapshot: { hobkins: [{ id, state: 'waiting', run: null }] } }) },
      runCommand: async (...args: unknown[]) => {
        calls.push(args)
        if (failNext) {
          const error = failNext
          failNext = null
          throw error
        }
        return { id, run: `hobkin:${id}:2`, engine: { kind: 'antigravity', model: 'gemini-4-neon', effort: 'xhigh' } }
      },
    },
  })
  const { AntigravityHandoffOffer } = await import('../src/features/hobkins/AntigravityHandoffOffer.tsx')
  interface TestNode {
    tagName?: string
    childNodes: TestNode[]
    click: () => void
    disabled?: boolean
  }
  const buttons = (node: TestNode): TestNode[] => [
    ...(node.tagName === 'BUTTON' ? [node] : []),
    ...node.childNodes.flatMap((child) => buttons(child)),
  ]

  // Installed and signed in: renders handoff button and calls hobkin.handoffAntigravity.
  const view = await mountView(() => createElement(AntigravityHandoffOffer, { id, fromRun, handoff }))
  try {
    assert.match(view.container.textContent, /Hand off to Antigravity/)
    assert.match(view.container.textContent, /Gemini 4 Neon · xhigh/)
    const [handoffButton] = buttons(view.container as unknown as TestNode)
    assert.ok(handoffButton)
    failNext = new Error('Antigravity timed out.')
    await view.change(() => handoffButton.click())
    assert.match(view.container.textContent, /Antigravity timed out\./)
    await view.change(() => handoffButton.click())
    assert.deepEqual(calls, [
      ['hobkin.handoffAntigravity', { id, fromRun, model: 'gemini-4-neon', effort: 'xhigh' }],
      ['hobkin.handoffAntigravity', { id, fromRun, model: 'gemini-4-neon', effort: 'xhigh' }],
    ])
  } finally {
    await view.unmount()
  }

  // Clicking "Not now" hides the offer cleanly.
  const dismissView = await mountView(() => createElement(AntigravityHandoffOffer, { id, fromRun, handoff }))
  try {
    const [, notNow] = buttons(dismissView.container as unknown as TestNode)
    assert.ok(notNow)
    await dismissView.change(() => notNow.click())
    assert.equal(dismissView.container.textContent, '')
  } finally {
    await dismissView.unmount()
  }

  // Uninstalled and signed-out states do not expose a clickable handoff button.
  state = agyState({ installed: false })
  const missingView = await mountView(() => createElement(AntigravityHandoffOffer, { id, fromRun, handoff }))
  try {
    assert.match(missingView.container.textContent, /not installed/)
    assert.doesNotMatch(missingView.container.textContent, /Hand off to Antigravity/)
  } finally {
    await missingView.unmount()
  }

  state = agyState({ installed: true, signedIn: false })
  const signedOutView = await mountView(() => createElement(AntigravityHandoffOffer, { id, fromRun, handoff }))
  try {
    assert.match(signedOutView.container.textContent, /Sign in to Antigravity CLI/)
    assert.doesNotMatch(signedOutView.container.textContent, /Hand off to Antigravity/)
  } finally {
    await signedOutView.unmount()
  }
})
