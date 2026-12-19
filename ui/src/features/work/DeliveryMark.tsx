import { Check, CheckCheck } from 'lucide-react'
import { cn } from '@/lib/utils.ts'
import type { AgentNote } from './agent-threads.ts'

/**
 * How far a message the user sent an agent has got, in the corner of its bubble, as a chat app marks it: a faint check while it is
 * still on its way to the host, one once it waits for the agent, two once the agent took it in. The checks take no line of their own. A message that was not sent, or not confirmed, says why instead.
 */
export function DeliveryMark({ delivery, why, inline = false }: { delivery: AgentNote['delivery'] | null; why?: string; inline?: boolean }) {
  if (delivery === 'sending' || delivery === 'waiting' || delivery === 'received') {
    return (
      <p role="status" data-delivery-check="" className={cn('text-muted-foreground', !inline && 'absolute right-2 bottom-2')}>
        {delivery === 'received' ? (
          <CheckCheck className="size-3.5" aria-hidden="true" />
        ) : (
          <Check className={cn('size-3.5', delivery === 'sending' && 'opacity-40')} aria-hidden="true" />
        )}
        <span className="sr-only">{delivery === 'received' ? 'Received' : delivery === 'waiting' ? 'Waiting' : 'Sending'}</span>
      </p>
    )
  }
  if (!delivery) return null
  return (
    <p role="status" className={cn('mt-1 text-[11px] leading-normal', delivery === 'local' ? 'text-muted-foreground' : 'text-bad-fg')}>
      {delivery === 'refused' ? `Not sent · ${why}` : delivery === 'unconfirmed' ? `Delivery not confirmed · ${why}` : 'Sample message · kept in this window only.'}
    </p>
  )
}
