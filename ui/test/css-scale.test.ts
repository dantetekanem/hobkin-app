import assert from 'node:assert/strict'
import { test } from 'node:test'
import { scaleDeclaration, scaleFontSize, scaleLine, scaleRadius } from '../css-scale.ts'

const rewrite = (prop: string, value: string) => {
  const declaration = { prop, value }
  scaleDeclaration(declaration)
  return declaration.value
}

test('the defaults keep every value as it was: each rewrite falls back to the value as written', () => {
  assert.equal(rewrite('font-size', '13px'), 'calc(13px * var(--hb-font-scale, 1))')
  assert.equal(rewrite('border-radius', '18px'), 'calc(18px * var(--hb-radius-scale, 1))')
  assert.equal(rewrite('border-radius', '2147483647px'), 'var(--hb-round, 2147483647px)')
  assert.equal(rewrite('border-radius', 'calc(infinity * 1px)'), 'var(--hb-round, calc(infinity * 1px))')
  assert.equal(rewrite('border-width', '1px'), 'var(--hb-line, 1px)')
  assert.equal(rewrite('border-bottom-width', '2px'), 'calc(var(--hb-line, 1px) * 2)')
  assert.equal(rewrite('border-inline-width', '1px'), 'var(--hb-line, 1px)')
  assert.equal(rewrite('border', '1px solid var(--hb-border)'), 'var(--hb-line, 1px) solid var(--hb-border)')
  assert.equal(rewrite('border-top-left-radius', '9999px'), 'var(--hb-round, 9999px)')
})

test('what already follows a variable, or is not a pixel size, is left alone', () => {
  for (const [prop, value] of [
    ['border-radius', 'calc(var(--radius) * 1.43)'],
    ['border-radius', 'min(calc(var(--radius) * .72), 10px)'],
    ['border-radius', '50%'],
    ['border-radius', 'inherit'],
    ['border-radius', '0'],
    ['border-width', '0px'],
    ['border-top-width', 'calc(1px * var(--tw-divide-y-reverse))'],
    ['border', '12px solid red'],
    ['font-size', '0.87em'],
    ['outline-width', '2px'],
    ['--radius', '14px'],
    ['padding', '1px'],
  ]) {
    assert.equal(rewrite(prop!, value!), value, `${prop}: ${value}`)
  }
})

test('a rewritten value is left alone when PostCSS visits it again', () => {
  for (const value of [scaleFontSize('13px'), scaleRadius('18px'), scaleRadius('2147483647px'), scaleLine('1px'), scaleLine('3px')]) {
    assert.equal(scaleFontSize(value), value)
    assert.equal(scaleRadius(value), value)
    assert.equal(scaleLine(value), value)
  }
})

test('corners with two values keep both, each scaled', () => {
  assert.equal(rewrite('border-radius', '24px 6px'), 'calc(24px * var(--hb-radius-scale, 1)) calc(6px * var(--hb-radius-scale, 1))')
})
