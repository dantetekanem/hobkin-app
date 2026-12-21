import assert from 'node:assert/strict'
import { test } from 'node:test'
import type { EngineOffer } from '../src/features/hobkins/rules.ts'
import { choiceOnTab, openingFocus, startTakesKeyboard } from '../src/features/hobkins/sheet-keyboard.ts'

/** A stand-in for an element: the elements it holds, and whether it is a disabled button. */
function fakeElement(name: string, { holds = [], disabled = false }: { holds?: readonly Element[]; disabled?: boolean } = {}): HTMLButtonElement {
  const element = {
    name,
    disabled,
    contains: (other: unknown): boolean => other === element || holds.some((held) => held.contains(other as Node)),
  }
  return element as unknown as HTMLButtonElement
}

const start = fakeElement('Start')
const folderField = fakeElement('Folder')
const form = fakeElement('form', { holds: [folderField, start] })
const sheet = fakeElement('sheet', { holds: [form] })
const pageBehind = fakeElement('talk box behind the sheet')

const models = [
  { id: 'openai/gpt-5', name: 'GPT-5', provider: 'OpenAI', efforts: ['medium', 'high'] as const },
  { id: 'openai/gpt-6.3-astra', name: 'Astra', provider: 'OpenAI', efforts: ['high', 'max'] as const, persistent: true as const },
]

const offers: EngineOffer[] = [
  { kind: 'tier', tier: 'fast', claude: null, label: 'Fast', model: 'GPT-5 mini', effort: 'low' },
  { kind: 'tier', tier: 'mid', claude: null, label: 'Mid', model: 'GPT-5', effort: 'medium' },
  { kind: 'tier', tier: 'high', claude: null, label: 'High', model: 'GPT-5', effort: 'high' },
  { kind: 'tier', tier: 'max', claude: null, label: 'Max', model: 'GPT-5', effort: 'max' },
  { kind: 'claude', label: 'Claude Code' },
  { kind: 'antigravity', label: 'Antigravity', models: [] },
  { kind: 'pi', label: 'Custom', models },
  {
    kind: 'autoresearch',
    label: 'Autoresearch',
    tiers: [
      { tier: 'fast', label: 'Fast', model: 'GPT-5 mini', effort: 'low' },
      { tier: 'mid', label: 'Mid', model: 'GPT-5', effort: 'medium' },
      { tier: 'high', label: 'High', model: 'GPT-5', effort: 'high' },
      { tier: 'max', label: 'Max', model: 'GPT-5', effort: 'max' },
    ],
  },
]

test('the sheet opens with the keyboard on Start when Start can be pressed', () => {
  assert.equal(openingFocus(start, sheet), start)
})

test('when Start is disabled the sheet itself takes the keyboard, never the page behind', () => {
  const waitingStart = fakeElement('Start', { disabled: true })

  assert.equal(openingFocus(waitingStart, sheet), sheet)
  assert.equal(openingFocus(null, sheet), sheet)
})

test('once Start can be pressed it takes the keyboard from the sheet or from the page behind', () => {
  assert.equal(startTakesKeyboard(sheet, form), true)
  assert.equal(startTakesKeyboard(form, form), true)
  assert.equal(startTakesKeyboard(pageBehind, form), true)
  assert.equal(startTakesKeyboard(null, form), true)
})

test('Tab and Shift+Tab cycle every offered model and mode, wrapping in either direction', () => {
  const tab = { key: 'Tab', shiftKey: false, altKey: false, ctrlKey: false, metaKey: false }
  const back = { ...tab, shiftKey: true }

  assert.deepEqual(choiceOnTab(tab, { kind: 'tier', tier: 'mid' }, offers), { kind: 'tier', tier: 'high' })
  assert.deepEqual(choiceOnTab(back, { kind: 'tier', tier: 'mid' }, offers), { kind: 'tier', tier: 'fast' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'tier', tier: 'max' }, offers), { kind: 'claude' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'claude', model: 'opus', effort: 'high' }, offers), { kind: 'antigravity' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'antigravity', model: 'default', effort: 'default' }, offers), {
    kind: 'pi',
    model: 'openai/gpt-5',
    effort: null,
  })
  assert.deepEqual(
    choiceOnTab(tab, { kind: 'antigravity' }, offers, { kind: 'pi', model: 'openai/gpt-6.3-astra', effort: 'persistent' }),
    { kind: 'pi', model: 'openai/gpt-6.3-astra', effort: null },
    'returns to the session custom model without silently re-enabling Persistent',
  )
  assert.deepEqual(choiceOnTab(tab, { kind: 'pi', model: 'openai/gpt-5', effort: 'high' }, offers), { kind: 'autoresearch', tier: 'mid' })
  assert.deepEqual(choiceOnTab(tab, { kind: 'autoresearch', tier: 'mid' }, offers), { kind: 'tier', tier: 'fast' })
  assert.deepEqual(choiceOnTab(back, { kind: 'tier', tier: 'fast' }, offers), { kind: 'autoresearch', tier: 'fast' })
  assert.deepEqual(choiceOnTab(back, { kind: 'autoresearch', tier: 'mid' }, offers), { kind: 'pi', model: 'openai/gpt-5', effort: null })
  assert.deepEqual(choiceOnTab(back, { kind: 'claude' }, offers), { kind: 'tier', tier: 'max' })

  // Skips apps that are not installed, and handles choices not present in offers.
  const withoutApps = offers.filter((offer) => offer.kind !== 'claude' && offer.kind !== 'antigravity')
  assert.deepEqual(choiceOnTab(tab, { kind: 'tier', tier: 'max' }, withoutApps), { kind: 'pi', model: 'openai/gpt-5', effort: null })
  assert.deepEqual(choiceOnTab(tab, { kind: 'claude' }, withoutApps), { kind: 'tier', tier: 'fast' })
  assert.deepEqual(choiceOnTab(back, { kind: 'claude' }, withoutApps), { kind: 'autoresearch', tier: 'mid' })

  assert.equal(choiceOnTab({ ...tab, ctrlKey: true }, { kind: 'tier', tier: 'mid' }, offers), null)
  assert.equal(choiceOnTab({ ...tab, key: 'Enter' }, { kind: 'tier', tier: 'mid' }, offers), null)
  assert.equal(choiceOnTab(tab, { kind: 'tier', tier: 'mid' }, []), null)
})

test('Start leaves the keyboard where the user moved it inside the form', () => {
  assert.equal(startTakesKeyboard(folderField, form), false)
  assert.equal(startTakesKeyboard(start, form), false)
})
