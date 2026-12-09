import { Dialog } from '@base-ui/react/dialog'
import { lazy, Suspense, type ComponentType } from 'react'
import { useStill } from '@/app/still.ts'
import { Button } from '@/components/ui/button.tsx'
import { useNerdStats } from './nerd-stats-store.ts'

// Keep the window lifetime independent of when the body is first loaded.
const openedAt = Date.now()
const StatsContent = lazy(() => import('./NerdStatsBody.tsx'))

/** The button in Settings. It only opens the panel, which the frame mounts once. */
export function NerdStats() {
  return <Button variant="ghost" size="sm" data-stop="" data-readings-stats-open="" onClick={() => useNerdStats.getState().setOpen(true)}>Nerd stats</Button>
}

/**
 * The panel, mounted once with the app's other overlays. Solid, so nothing behind it shows through, 80% of the window
 * wide and 60% tall. Only the open content reads the machine and measures the window.
 */
export function NerdStatsPanel({ Content = StatsContent }: { Content?: ComponentType<{ openedAt: number }> }) {
  const open = useNerdStats((state) => state.open)
  const setOpen = useNerdStats((state) => state.setOpen)
  const still = useStill()
  const fade = still ? '' : 'transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0'
  return (
    <Dialog.Root open={open} onOpenChange={setOpen}>
      <Dialog.Portal>
        <Dialog.Backdrop className={`fixed inset-0 z-50 bg-scrim ${fade}`} />
        <Dialog.Popup
          data-ui-drive-overlay="dialog"
          data-readings-stats-panel=""
          className={`fixed top-1/2 left-1/2 z-50 flex h-[60vh] w-[80vw] -translate-x-1/2 -translate-y-1/2 flex-col rounded-3xl bg-popover text-popover-foreground shadow-float outline-none ${fade}`}
        >
          <header className="flex shrink-0 items-center justify-between gap-3 px-6 pt-5 pb-3">
            <Dialog.Title className="text-lg font-semibold">Nerd stats</Dialog.Title>
            <Dialog.Close render={<Button variant="ghost" size="sm" />}>Close</Dialog.Close>
          </header>
          {open ? <Suspense fallback={null}><Content openedAt={openedAt} /></Suspense> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
