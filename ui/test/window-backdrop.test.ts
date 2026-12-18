import assert from 'node:assert/strict'
import { test } from 'node:test'
import { backdropOf, followBackdrop, startWindowBackdrop } from '../src/app/window-backdrop.ts'

/** A page whose background the test changes, and that counts what watches it. */
function fakePage(background: string) {
  let changed: (() => void) | null = null
  const page = {
    background,
    watching: 0,
    read: () => page.background,
    watch(listener: () => void) {
      page.watching += 1
      changed = listener
      return () => {
        page.watching -= 1
        changed = null
      }
    },
    change(next: string) {
      page.background = next
      changed?.()
    },
  }
  return page
}

test('the page background reads as how much of it shows and its color, in the forms WebKit gives', () => {
  assert.deepEqual(backdropOf('rgb(14, 15, 19)'), { opacity: 1, color: [14, 15, 19] })
  assert.deepEqual(backdropOf('rgba(240, 234, 214, 0.35)'), { opacity: 0.35, color: [240, 234, 214] })
  assert.deepEqual(backdropOf('rgb(240 234 214 / 50%)'), { opacity: 0.5, color: [240, 234, 214] })
  assert.deepEqual(backdropOf('color(srgb 0.0549 0.0588 0.0745)'), { opacity: 1, color: [14, 15, 19] })
  assert.deepEqual(backdropOf('color(srgb 0.941 0.918 0.839 / 0.8)'), { opacity: 0.8, color: [240, 234, 214] })
  assert.deepEqual(backdropOf('color(srgb 1.2 -0.01 1e-5)'), { opacity: 1, color: [255, 0, 0] })
  assert.equal(backdropOf('oklab(0.2 0.01 0.02)'), null, 'a form it does not read tells the shell nothing')
  assert.equal(backdropOf(''), null)
})

test('the shell hears the backdrop as the window starts, and again only when the page background changes', () => {
  const page = fakePage('rgb(14, 15, 19)')
  const told: unknown[] = []
  const stop = followBackdrop(page, (backdrop) => told.push(backdrop))
  assert.deepEqual(told, [{ opacity: 1, color: [14, 15, 19] }])

  page.change('rgb(14, 15, 19)')
  page.change('lab(20 1 2)')
  assert.equal(told.length, 1, 'the same background, or one it cannot read, tells nothing')

  page.change('color(srgb 0.0549 0.0588 0.0745 / 0.8)')
  assert.deepEqual(told.at(-1), { opacity: 0.8, color: [14, 15, 19] })
  page.change('rgb(14, 15, 19)')
  assert.deepEqual(told.at(-1), { opacity: 1, color: [14, 15, 19] })
  assert.equal(told.length, 3)

  stop()
  assert.equal(page.watching, 0)
})

test('sliding opacity below 100% paints in the page without reapplying the same native blur', () => {
  const page = fakePage('rgb(14, 15, 19)')
  const told: unknown[] = []
  const stop = followBackdrop({ ...page, blur: () => 20 }, (backdrop) => told.push(backdrop))
  for (let step = 19; step >= 2; step--) page.change(`rgba(14, 15, 19, ${step / 20})`)
  page.change('rgba(25, 25, 28, 0.75)')
  page.change('rgb(25, 25, 28)')
  page.change('rgb(32, 32, 34)')
  assert.deepEqual(told, [
    { opacity: 1, color: [14, 15, 19], blur: 0 },
    { opacity: 0.95, color: [14, 15, 19], blur: 20 },
    { opacity: 1, color: [25, 25, 28], blur: 0 },
    { opacity: 1, color: [32, 32, 34], blur: 0 },
  ])
  stop()
})

test('a shell from before the command is never asked, and the page is not watched', async () => {
  const page = fakePage('rgb(14, 15, 19)')
  startWindowBackdrop(async () => ({ backdrop: null }), page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.equal(page.watching, 0)
})

test('a shell with the command hears the backdrop, and a refusal changes nothing in the window', async () => {
  const page = fakePage('rgb(14, 15, 19)')
  const told: unknown[] = []
  const stop = startWindowBackdrop(async () => ({
    backdrop: {
      set: async (backdrop) => {
        told.push(backdrop)
        throw new Error('not the main window')
      },
    },
  }), page)
  await new Promise((resolve) => setTimeout(resolve, 0))
  assert.deepEqual(told, [{ opacity: 1, color: [14, 15, 19] }])
  assert.equal(page.watching, 1)
  stop()
  assert.equal(page.watching, 0)
})

test('adjustable blur tracks 0/6/12/20 when translucent, preserves 20 by default, and always disables blur when solid', () => {
  let changed: (() => void) | null = null
  let background = 'rgba(14, 15, 19, 0.7)'
  let blur = 20
  const page = {
    read: () => background,
    blur: () => blur,
    watch(listener: () => void) {
      changed = listener
      return () => { changed = null }
    },
    emit() {
      changed?.()
    },
  }
  const told: unknown[] = []
  const stop = followBackdrop(page, (backdrop) => told.push(backdrop))
  assert.deepEqual(told, [{ opacity: 0.7, color: [14, 15, 19], blur: 20 }])

  for (const level of [12, 6, 0, 20]) {
    blur = level
    page.emit()
    assert.deepEqual(told.at(-1), { opacity: 0.7, color: [14, 15, 19], blur: level })
  }
  const beforeSolid = told.length

  // Turning opaque always forces blur to 0, even while saved blur is 20.
  background = 'rgb(14, 15, 19)'
  page.emit()
  assert.deepEqual(told.at(-1), { opacity: 1, color: [14, 15, 19], blur: 0 })
  assert.equal(told.length, beforeSolid + 1)

  // Changing saved blur while opaque stays at effective blur 0 without redundant IPC calls.
  blur = 6
  page.emit()
  assert.equal(told.length, beforeSolid + 1)

  // Becoming translucent again applies the saved blur level immediately.
  background = 'rgba(14, 15, 19, 0.7)'
  page.emit()
  assert.deepEqual(told.at(-1), { opacity: 0.7, color: [14, 15, 19], blur: 6 })
  stop()
})
