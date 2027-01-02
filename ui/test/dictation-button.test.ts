import { keyLabel } from '../src/lib/platform.ts'
import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cloneElement, createElement, type ReactElement, type ReactNode } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'

readViews({
  'components/ui/tooltip.tsx': {
    Tooltip: passing,
    TooltipTrigger: ({ render, children }: { render: ReactElement<{ children?: ReactNode }>; children?: ReactNode }) => cloneElement(render, {}, children),
    TooltipContent: ({ children }: { children?: ReactNode }) => createElement('div', { 'data-slot': 'tooltip-content' }, children),
  },
})

const { useDictation } = await import('../src/features/voice/dictation-window.ts')
const { DictationButton } = await import('../src/features/voice/DictationButton.tsx')

function clickTrusted(node: { bubble?: (type: string, key?: string, extra?: object) => void }) {
  node.bubble?.('click', undefined, { isTrusted: true })
}

test('DictationButton hosts the hover screen-capture toggle with both shortcuts and arms screen capture on click', async () => {
  const target = 'hobkin:11223344'
  const prior = useDictation.getState()
  useDictation.setState({ target: null, phase: 'idle', screenCapture: false, screenCaptureId: null, armedScreenCapture: {} }, true)

  const view = await mountView(() => createElement(DictationButton, { target, disabled: false }))
  try {
    const mic = view.container.querySelector('button[aria-label="Dictate with Hex"]')
    assert.ok(mic, 'voice dictation button renders')
    assert.equal(view.container.querySelector('[data-dictation-screen-armed]'), null, 'no armed dot before toggling')

    const tooltip = view.container.querySelector('[data-slot="tooltip-content"]')
    assert.ok(tooltip, 'hover tooltip renders')
    assert.ok(tooltip.textContent.includes(keyLabel('⌃⌘V')))
    assert.ok(tooltip.textContent.includes(keyLabel('⇧⌃⌘V')))

    const toggle = tooltip.querySelector(`[data-dictation-screen-toggle="${target}"]`)
    assert.ok(toggle, 'screen-capture toggle lives inside the voice hover tooltip')
    assert.equal(String(toggle.attributes['aria-pressed']), 'false')

    // Toggling from the hover card arms screen capture for the next dictation and shows the indicator dot.
    await view.change(() => clickTrusted(toggle as any))
    assert.equal(useDictation.getState().armedScreenCapture[target], true)
    assert.equal(String(toggle.attributes['aria-pressed']), 'true')
    assert.match(toggle.textContent, /Screen on/)
    assert.ok(view.container.querySelector('[data-dictation-screen-armed]'), 'armed dot shows on the mic button')

    // Toggling again disarms it and clears the indicator dot.
    await view.change(() => clickTrusted(toggle as any))
    assert.equal(useDictation.getState().armedScreenCapture[target], undefined)
    assert.equal(String(toggle.attributes['aria-pressed']), 'false')
    assert.match(toggle.textContent, /Screen off/)
    assert.equal(view.container.querySelector('[data-dictation-screen-armed]'), null)
  } finally {
    await view.unmount()
    useDictation.setState(prior, true)
  }
})
