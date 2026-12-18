import { useRef, useState } from 'react'
import { useShallow } from 'zustand/react/shallow'
import type { QuotaWait } from '#shared/protocol/snapshot.ts'
import { Button } from '@/components/ui/button.tsx'
import { useHost } from '@/lib/host/index.ts'
import { canCancelQuota, quotaWaitsFor, quotaWaitView, requestQuotaCancel } from './quota-wait.ts'
import { useNow } from './use-now.ts'

const localTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'medium' })

export function QuotaWaitStrip({ conversation }: { conversation: string }) {
  const [epoch, ...waits] = useHost(useShallow((host) => [host.epoch, ...quotaWaitsFor(host, conversation)] as const))
  return waits.map((wait) => <WaitLine key={JSON.stringify([epoch, wait.conversation, wait.run, wait.id])} epoch={epoch} wait={wait} />)
}

function WaitLine({ epoch, wait }: { epoch: number; wait: QuotaWait }) {
  const now = useNow(wait.status === 'waiting' && wait.resetAt !== null)
  const { status, resetAt, countdown } = quotaWaitView(wait, now)
  const submitting = useRef(false)
  const [cancel, setCancel] = useState<'ready' | 'pending' | 'accepted' | 'not-cancelled' | 'failed'>('ready')
  const disabled = cancel === 'pending' || cancel === 'accepted'
  const cancelStatus = cancel === 'accepted' ? 'Cancellation accepted.' : cancel === 'not-cancelled' ? 'The host did not cancel this wait.' : cancel === 'failed' ? 'Could not cancel the wait. Try again.' : null

  const cancelWait = async () => {
    if (submitting.current) return
    const request = requestQuotaCancel(epoch, wait)
    if (!request) return
    submitting.current = true
    setCancel('pending')
    try {
      const { cancelled } = await request
      setCancel(cancelled ? 'accepted' : 'not-cancelled')
      submitting.current = cancelled
    } catch {
      setCancel('failed')
      submitting.current = false
    }
  }

  return (
    <div className="mb-1 flex flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-xl border border-border-strong/50 bg-card px-3 py-2 text-[13px] text-muted-foreground">
      <div className="min-w-0 flex-1">
        <p role="status">
          {status}{resetAt === null ? null : <> <time dateTime={new Date(resetAt).toISOString()}>{localTime.format(resetAt)}</time>.</>}
          {canCancelQuota(wait) && cancelStatus ? ` ${cancelStatus}` : null}
        </p>
        {/* Ticks stay available to assistive technology without announcing each passing second. */}
        {countdown ? <p role="timer" aria-live="off" className="tabular-nums">{countdown} remaining</p> : null}
      </div>
      {canCancelQuota(wait) ? (
        <Button type="button" variant="secondary" size="sm" disabled={disabled} onClick={() => void cancelWait()}>
          {cancel === 'pending' ? 'Cancelling…' : cancel === 'accepted' ? 'Cancelled' : 'Cancel wait'}
        </Button>
      ) : null}
    </div>
  )
}
