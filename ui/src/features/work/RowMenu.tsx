import { nativeEllipsis, nativePopup, nativeItem } from '@/app/NativeSecondaryMenu.tsx'
import { Ellipsis } from 'lucide-react'
import { useEffect, useId, useRef, useState } from 'react'
import { finishedActionRowVersion } from '#shared/protocol/finished-action-navigation.ts'
import { useView } from '@/app/view-store.ts'
import { Button } from '@/components/ui/button.tsx'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx'
import { finishedReviewId } from '@/features/review/entry.ts'
import { useStackStart } from '@/features/review/use-stack-start.ts'
import type { FinishedChange } from '@/lib/host/index.ts'
import { openAddress } from '@/lib/open-link.ts'
import { activateMenuItem, menuItemsOf } from './row-menu.ts'
import type { useChangeActions } from './row-actions.ts'
import { TryItItem, TryItSheet } from './TryItSheet.tsx'

/**
 * A row's "⋯": every action the change can take, so the row's one action is never the only way. It lists hobkin's own
 * choices for the change in its words, Review, a reply, Try it for a code project's change, and Make it a stack. Close without merging asks twice, as it does in the open row. It is one of the row's own controls, in a fixed
 * place right after its one action.
 */
type Actions = ReturnType<typeof useChangeActions>

const ARMED_MS = 10_000

export function RowMenu({ change, live, actions, reviewing, onReply }: { change: FinishedChange; live: boolean; actions: Actions; reviewing: boolean; /** Opens the row's reply box. Missing where the row has none. */ onReply?: () => void }) {
  const mount = useId()
  const version = finishedActionRowVersion(change)
  const [open, setOpen] = useState(false)
  const [armed, setArmed] = useState<string | null>(null)
  // Try it's sheet, drawn once it has been opened, so a row whose sheet never opened holds none.
  const [trying, setTrying] = useState<boolean | null>(null)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const reviewId = finishedReviewId(change, live)
  const review = () => {
    if (reviewId) useView.getState().openReviewFor(reviewId)
  }
  // The list is worked out only while the menu is open.
  const items = open ? menuItemsOf(change, { canReview: Boolean(reviewId), reviewing, canReply: Boolean(onReply) }) : []
  const offersStack = Boolean(reviewId)

  return (
    <>
      <DropdownMenu
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) {
            clearTimeout(timer.current)
            setArmed(null)
          }
        }}
      >
        <DropdownMenuTrigger
          render={<Button {...nativeEllipsis(mount,`More for ${change.title}`,version)} variant="ghost" size="icon-sm" data-row-control="" data-work-try-menu={change.key} data-work-action-trigger={live ? change.key : undefined} data-work-action-mount={mount} data-work-action-version={version} tabIndex={-1} aria-label={`More for ${change.title}`} title="Everything this change can do" className="shrink-0 text-muted-foreground" />}
        >
          <Ellipsis aria-hidden="true" />
        </DropdownMenuTrigger>
        <DropdownMenuContent {...nativePopup(mount)} data-work-try-popup={change.key} data-work-action-popup={live ? mount : undefined} data-work-action-version={version} align="end" className="w-auto min-w-56">
          {items.map((item) => {
            const disabled = item.disabled || (actions.busy && item.kind !== 'review' && item.kind !== 'open' && item.kind !== 'reply')
            const confirming = item.kind === 'confirm' && armed === item.id
            return (
              <DropdownMenuItem
                key={`${item.kind}:${item.id}`}
                {...nativeItem(`${item.kind}:${item.id}`,confirming?`Press again: ${item.label}`:item.label,'handoff',version)}
                data-work-action-option={live && item.kind !== 'review' && item.kind !== 'open' ? item.id : undefined}
                data-work-action-armed={String(confirming)}
                variant={item.destructive ? 'destructive' : 'default'}
                disabled={disabled}
                closeOnClick={!(item.kind === 'confirm' && !confirming)}
                onClick={() => {
                  if (disabled) return
                  activateMenuItem(item, confirming, {
                    review, open: () => openAddress(change.pr!), again: () => void actions.reviewAgain(),
                    reply: () => onReply?.(), choose: choice => void actions.choose(choice),
                    arm: id => {
                      setArmed(id)
                      clearTimeout(timer.current)
                      timer.current = setTimeout(() => setArmed(null), ARMED_MS)
                    },
                  })
                }}
              >
                {confirming ? `Press again: ${item.label}` : item.label}
              </DropdownMenuItem>
            )
          })}
          {open ? <TryItItem change={change} onTry={() => setTrying(true)} /> : null}
          {offersStack ? <StackItem id={reviewId!} live={live} /> : null}
        </DropdownMenuContent>
      </DropdownMenu>
      {trying === null ? null : <TryItSheet open={trying} change={change} live={live} onClose={() => setTrying(false)} />}
    </>
  )
}

/** Make it a stack, as the review's corner has it. It exists only while the menu is open, so a closed row holds no store for it. */
function StackItem({ id, live }: { id: string; live: boolean }) {
  const stack = useStackStart(id, live)
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem {...nativeItem('stack',stack.busy?'Starting the agent…':'Make it a stack','handoff')} data-tip-use="stack" disabled={stack.busy} onClick={() => void stack.press()} title={stack.error ?? 'An agent splits the change into layers.'}>
        {stack.busy ? 'Starting the agent…' : 'Make it a stack'}
      </DropdownMenuItem>
    </>
  )
}
