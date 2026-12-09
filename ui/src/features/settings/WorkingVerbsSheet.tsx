import { Dialog } from '@base-ui/react/dialog'
import { useStill } from '@/app/still.ts'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'
import { useSettings } from './store.ts'
import { ACTION_WORD, DEFAULT_WORKING_VERBS, readWorkingVerbs, verbsOf, WORKING_ACTIONS } from './working-verbs.ts'

/**
 * The verbs the working line over a talk box says, in a sheet built as the Workload sheet is (the user, 2026-12-03: "a
 * button that open more things (like the workload does, but no shortcut)"): one list for each thing an agent does, side
 * by side, Thinking, Running and Working, each one verb a line. Each list is saved as it is typed.
 */
export function WorkingVerbsSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const still = useStill()
  const fade = still
    ? 'transition-opacity duration-150 data-[starting-style]:opacity-0 data-[ending-style]:opacity-0'
    : 'transition-[translate,scale,opacity] duration-[360ms] ease-[var(--ease-drawer)] data-[starting-style]:translate-y-[-46%] data-[starting-style]:scale-[0.96] data-[starting-style]:opacity-0 data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[ending-style]:duration-[180ms]'
  return (
    <Dialog.Root open={open} onOpenChange={(next) => { if (!next) onClose() }}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-sm transition-opacity duration-[240ms] data-[ending-style]:opacity-0 data-[starting-style]:opacity-0" />
        <Dialog.Popup
          data-ui-drive-overlay="dialog"
          data-working-verbs-settings-panel=""
          className={cn(
            'scroll-quiet fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100vh-48px)] w-[min(980px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-y-auto rounded-[28px] bg-background shadow-float outline-none',
            fade,
          )}
        >
          {open ? <Lists /> : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Lists() {
  const lists = readWorkingVerbs(useSettings((state) => state.workingVerbs as unknown))
  const setList = useSettings((state) => state.setWorkingVerbs)
  const reset = useSettings((state) => state.resetWorkingVerbs)
  const unchanged = WORKING_ACTIONS.every((action) => lists[action] === DEFAULT_WORKING_VERBS[action])
  return (
    <div className="flex flex-col px-7 pt-6 pb-6">
      <header className="flex items-start gap-4 pb-4">
        <div className="min-w-0 flex-1">
          <Dialog.Title className="font-heading text-[22px] leading-tight font-semibold tracking-[-0.02em]">Working verbs</Dialog.Title>
          <Dialog.Description className="mt-1 text-[13.5px] leading-relaxed text-muted-foreground">
            The line over a talk box says what an agent is doing: its own word first, Thinking, Running or Working, then one of these at a time. One verb a line; each list is saved as you type.
          </Dialog.Description>
        </div>
        <Dialog.Close render={<Button variant="ghost" size="sm" className="text-muted-foreground" />}>
          Close <Kbd>esc</Kbd>
        </Dialog.Close>
      </header>
      <div className="grid grid-cols-3 gap-4 @max-[620px]:grid-cols-1">
        {WORKING_ACTIONS.map((action) => {
          const count = verbsOf(lists[action]).length
          return (
            <label key={action} className="flex min-w-0 flex-col gap-1.5">
              <span className="flex items-baseline justify-between gap-2">
                <span className="eyebrow">{ACTION_WORD[action]}</span>
                <span className="text-[12px] text-muted-foreground tabular-nums">{count === 1 ? '1 verb' : `${count} verbs`}</span>
              </span>
              <textarea
                data-color-verbs-control="working-verbs-list"
                data-color-verbs-action={action}
                aria-label={`${ACTION_WORD[action]} verbs, one a line`}
                rows={10}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                value={lists[action]}
                onChange={(event) => setList(action, event.currentTarget.value)}
                className="min-h-[220px] w-full resize-y rounded-xl border border-border-strong bg-tone-1 px-3 py-2 font-mono text-[13px] leading-[1.6]"
              />
            </label>
          )
        })}
      </div>
      <footer className="mt-4 flex items-center justify-between gap-3 border-t border-border pt-4">
        <p className="text-[12px] text-muted-foreground">An empty list says only its own word.</p>
        <Button type="button" variant="ghost" size="sm" data-color-verbs-control="working-verbs-reset" disabled={unchanged} onClick={reset}>Reset to the defaults</Button>
      </footer>
    </div>
  )
}
