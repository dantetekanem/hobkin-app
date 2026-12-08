import assert from 'node:assert/strict'
import { test } from 'node:test'
import { menuIndicatorFor } from '../src/integration/menu-indicator.ts'

test('a valid menu reads back cleaned', () => {
  const slices = { study: { menu: {
    icon: 'target', tone: 'warn', badge: '  64%  ', progress: 0.64, title: 'Toward the goal',
    items: [{ label: 'Reading', value: '72%', tone: 'ok', ask: 'Plan my reading' }],
    ask: { label: 'Ask Hobkin', prompt: 'What should I study today?' },
  } } }
  assert.deepEqual(menuIndicatorFor(slices, 'study', 'today'), {
    icon: 'target', tone: 'warn', badge: '64%', progress: 0.64, title: 'Toward the goal',
    items: [{ label: 'Reading', value: '72%', tone: 'ok', ask: 'Plan my reading' }],
    ask: { label: 'Ask Hobkin', prompt: 'What should I study today?' },
  })
})

test('progress clamps to 0..1 and drops when not finite', () => {
  assert.equal(menuIndicatorFor({ a: { menu: { progress: 3 } } }, 'a', 's')?.progress, 1)
  assert.equal(menuIndicatorFor({ a: { menu: { progress: -2 } } }, 'a', 's')?.progress, 0)
  assert.equal(menuIndicatorFor({ a: { menu: { progress: Number.NaN } } }, 'a', 's'), null)
  assert.equal(menuIndicatorFor({ a: { menu: { progress: Number.POSITIVE_INFINITY } } }, 'a', 's'), null)
  assert.equal(menuIndicatorFor({ a: { menu: { progress: '0.5' } } }, 'a', 's'), null)
})

test('text is capped and items keep at most five valid rows', () => {
  const long = 'x'.repeat(700)
  const found = menuIndicatorFor({ a: { menu: {
    badge: long, title: long,
    items: [...Array.from({ length: 7 }, (_, at) => ({ label: `${at} ${long}`, value: long, ask: long }))],
    ask: { label: long, prompt: long },
  } } }, 'a', 's')
  assert.equal(found?.badge?.length, 12)
  assert.equal(found?.title?.length, 160)
  assert.equal(found?.items?.length, 5)
  assert.equal(found?.items?.[0]?.label.length, 60)
  assert.equal(found?.items?.[0]?.value?.length, 16)
  assert.equal(found?.items?.[0]?.ask?.length, 600)
  assert.deepEqual([found?.ask?.label.length, found?.ask?.prompt.length], [48, 600])
})

test('menuByScreen wins over menu for its screen, and menu covers the others', () => {
  const slices = { a: { menu: { badge: 'all' }, menuByScreen: { one: { badge: 'one' } } } }
  assert.equal(menuIndicatorFor(slices, 'a', 'one')?.badge, 'one')
  assert.equal(menuIndicatorFor(slices, 'a', 'two')?.badge, 'all')
})

test('invalid tones, unknown icons, blank items, half asks and missing slices drop out', () => {
  assert.equal(menuIndicatorFor({ a: { menu: { tone: 'purple', icon: 'rocket' } } }, 'a', 's'), null)
  assert.deepEqual(menuIndicatorFor({ a: { menu: {
    badge: 'ok', items: [{ label: '   ' }, { value: '3' }, 'row', { label: 'Kept', tone: 'loud', value: 4 }], ask: { label: 'Ask' },
  } } }, 'a', 's'), { badge: 'ok', items: [{ label: 'Kept' }] })
  assert.equal(menuIndicatorFor({}, 'a', 's'), null)
  assert.equal(menuIndicatorFor({ a: null }, 'a', 's'), null)
  assert.equal(menuIndicatorFor({ a: { menu: [] } }, 'a', 's'), null)
  assert.equal(menuIndicatorFor({ a: { other: true } }, 'a', 's'), null)
})
