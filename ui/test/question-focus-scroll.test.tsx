import { expect, test } from 'bun:test'
import { createElement } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'

const motion = Object.fromEntries(['div', 'button', 'section', 'li', 'ul', 'p', 'span'].map(tag => [
  tag,
  ({ initial: _i, animate: _a, exit: _e, variants: _v, transition: _t, layoutId: _l, ...props }: any) => createElement(tag, props),
]))
readViews({
  'motion/react': { motion, AnimatePresence: passing, useIsPresent: () => true },
  'avatar/Hob.tsx': { Hob: () => null },
})

test('opening QuestionSheet focuses controls with preventScroll so WebKit never shifts the root window', async () => {
  const prevLocation = Object.getOwnPropertyDescriptor(globalThis, 'location')
  if (!prevLocation) Object.defineProperty(globalThis, 'location', { configurable: true, value: { search: '' } })
  const prevWindow = Object.getOwnPropertyDescriptor(globalThis, 'window')
  if (!prevWindow) {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: {
        localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
        matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
        addEventListener() {},
        removeEventListener() {},
      },
    })
  }
  const { QuestionSheet } = await import('../src/features/questions/QuestionSheet.tsx')
  const { useQuestions } = await import('../src/features/questions/store.ts')
  const { emptyQueue } = await import('../src/features/questions/queue.ts')
  const { useSetup } = await import('../src/features/onboarding/store.ts')
  const { useTour } = await import('../src/features/tour/store.ts')

  const prevQ = useQuestions.getState()
  const prevSetup = useSetup.getState()
  const prevTour = useTour.getState()
  const focusCalls: (FocusOptions | undefined)[] = []
  let restoredFocus: (() => void) | undefined

  useSetup.setState({ open: false })
  useTour.setState({ open: false })
  useQuestions.setState({
    opened: 'rev-1',
    queue: {
      ...emptyQueue,
      waiting: [{
        id: 'q1',
        revision: 'rev-1',
        from: 'hobkin',
        question: 'Approve action?',
        choices: [{ value: 'yes', label: 'Approve' }, { value: 'no', label: 'Deny' }],
        other: false,
      }],
    },
  })
  const prevRaf = Object.getOwnPropertyDescriptor(globalThis, 'requestAnimationFrame')
  if (!prevRaf) Object.defineProperty(globalThis, 'requestAnimationFrame', { configurable: true, value: () => 0 })
  const view = await mountView(() => {
    if (!restoredFocus && typeof globalThis.HTMLElement === 'function') {
      const doc = globalThis.document as unknown as Record<string, unknown>
      doc.hasFocus ??= () => false
      const proto = globalThis.HTMLElement.prototype as { focus?: (opts?: FocusOptions) => void }
      const orig = proto.focus
      proto.focus = function (options?: FocusOptions) {
        focusCalls.push(options)
        return orig?.call(this, options)
      }
      restoredFocus = () => {
        if (orig) proto.focus = orig
        else delete proto.focus
      }
    }
    return createElement(QuestionSheet)
  }, true)
  try {
    expect(focusCalls.length).toBeGreaterThan(0)
    expect(focusCalls.every(opts => opts?.preventScroll === true)).toBe(true)
  } finally {
    restoredFocus?.()
    await view.unmount()
    useQuestions.setState(prevQ, true)
    useSetup.setState(prevSetup, true)
    useTour.setState(prevTour, true)
    if (!prevRaf) Reflect.deleteProperty(globalThis, 'requestAnimationFrame')
    if (!prevLocation) Reflect.deleteProperty(globalThis, 'location')
    if (!prevWindow) Reflect.deleteProperty(globalThis, 'window')
  }
})
