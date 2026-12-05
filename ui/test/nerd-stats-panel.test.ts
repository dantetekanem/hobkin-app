import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mock } from 'bun:test'
import { createElement, lazy, useEffect, type ReactNode } from 'react'
import { mountView, passing, readViews } from './view-draws.ts'
import { useNerdStats } from '../src/features/settings/nerd-stats-store.ts'

// This is the real panel and React client renderer, with the dialog primitives stood in for the page.
// Keep its children mounted even after close, as can happen during an exit transition.
let closeDialog: (() => void) | undefined
readViews({
  'app/still.ts': { useStill: () => true },
  'components/ui/button.tsx': { Button: passing },
  '@base-ui/react/dialog': { Dialog: {
    Root: ({ onOpenChange, children }: { onOpenChange: (open: boolean) => void; children: ReactNode }) => {
      closeDialog = () => onOpenChange(false)
      return children
    },
    Portal: passing, Popup: passing, Backdrop: () => null, Title: passing, Close: passing,
  } },
})

test('the cold stats shell opens immediately, and closing before the body loads prevents collection', async () => {
  const beforeImport = Date.now()
  const { NerdStatsPanel } = await import('../src/features/settings/NerdStats.tsx')
  const afterImport = Date.now()
  let loads = 0
  let starts = 0
  let stops = 0
  function Probe({ openedAt }: { openedAt: number }) {
    useEffect(() => {
      assert.ok(openedAt >= beforeImport && openedAt <= afterImport, 'the window age begins at shell import')
      starts++
      return () => { stops++ }
    }, [openedAt])
    return 'Readings'
  }
  let finish!: (module: { default: typeof Probe }) => void
  const pending = new Promise<{ default: typeof Probe }>((resolve) => { finish = resolve })
  const Content = lazy(() => { loads++; return pending })
  const mounted = await mountView(() => createElement(NerdStatsPanel, { Content }))
  const open = (value: boolean) => useNerdStats.getState().setOpen(value)
  try {
    assert.equal(loads, 0)
    await mounted.change(() => open(true))
    assert.equal(mounted.container.textContent, 'Nerd statsClose')
    assert.equal(loads, 1)
    assert.equal(starts, 0)
    await mounted.change(() => closeDialog!())
    assert.equal(useNerdStats.getState().open, false, 'the dialog controls the store even during cold loading')
    await mounted.change(() => finish({ default: Probe }))
    assert.equal(starts, 0, 'a body arriving after close must never collect')
    assert.equal(mounted.container.textContent, 'Nerd statsClose')
    await mounted.change(() => open(true))
    assert.equal(mounted.container.textContent, 'Nerd statsCloseReadings')
    assert.equal(loads, 1, 'the resolved body is kept')
    assert.equal(starts, 1)
    await mounted.change(() => open(false))
    assert.equal(stops, 1, 'closing a loaded body stops collection')
    await mounted.change(() => open(true))
    assert.equal(starts, 2, 'each new open collects exactly once')
  } finally {
    await mounted.unmount()
    open(false)
    mock.restore()
  }
})
