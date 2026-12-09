import { Dialog } from '@base-ui/react/dialog'
import { useEffect, useRef } from 'react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button.tsx'
import { confirmLinkHandoff, type HandoffKind, useLinkHandoff } from './link-handoff.ts'
import type { LinkActions } from './catch.ts'

const prompt: Record<HandoffKind, string> = { 'system-file':'Open in default app', chrome:'Open PDF in Chrome', web:'Open in browser', mail:'Open in mail app', slack:'Open in Slack', review:'Open review in Hobkin' }

/** A CLI can stage one exact link, but cannot select or confirm anything on this protected surface. */
export function LinkHandoffDialog({ actions }: { actions: LinkActions & {openReview(id:string):void} }) {
  const request = useLinkHandoff(state => state.request)
  const prior = useRef(request)
  useEffect(() => {
    if (!request && prior.current) prior.current.returnFocus()
    prior.current = request
  }, [request])
  const cancel = () => request && useLinkHandoff.getState().dismiss(request)
  return (
    <Dialog.Root open={request !== null} onOpenChange={open => {if (!open) cancel()}}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-50 bg-scrim backdrop-blur-md" />
        <Dialog.Popup data-ui-drive-overlay="dialog" data-ui-link-handoff={request?.kind} data-ui-link-target={request?.target} className="fixed left-1/2 top-1/2 z-50 w-[min(420px,calc(100vw-48px))] -translate-x-1/2 -translate-y-1/2 rounded-[28px] bg-background p-6 shadow-float">
          {request && <>
            <Dialog.Title className="text-base font-semibold">{prompt[request.kind]}</Dialog.Title>
            <Dialog.Description className="mt-2 break-all text-sm text-muted-foreground">{request.target}</Dialog.Description>
            <p className="mt-3 text-sm text-muted-foreground">{request.kind === 'review' ? 'Opening this review may prepare or retrieve it.' : 'This opens outside the Hobkin window.'} Continue only if you want to open it.</p>
            <div className="mt-5 flex justify-end gap-2">
              <Button variant="outline" onClick={cancel}>Cancel</Button>
              <Button onClick={event => { if (event.nativeEvent.isTrusted && !confirmLinkHandoff(request, actions)) { cancel(); toast.error('This link or connected home changed. Inspect it again.') } }}>Open</Button>
            </div>
          </>}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  )
}
