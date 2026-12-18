import type { QuotaWait } from '#shared/protocol/snapshot.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { isLive, type HostState } from '@/lib/host/state.ts'

const NONE: readonly QuotaWait[] = []

/** Retained snapshots keep messages on screen, but they cannot describe an active wait. */
export function quotaWaitsFor(host: HostState, conversation: string): readonly QuotaWait[] {
  const { snapshot } = host
  if (!isLive(host) || !host.snapshotReady || snapshot.connection === 'offline' || snapshot.connection === 'connecting') return NONE
  return snapshot.quotaWaits?.filter((wait) => wait.conversation === conversation) ?? NONE
}

export const canCancelQuota = (wait: QuotaWait): boolean => wait.status === 'waiting' || wait.status === 'blocked'

export function canCancelQuotaWait(host: HostState, epoch: number, target: QuotaWait): boolean {
  return epoch === host.epoch && quotaWaitsFor(host, target.conversation).some(
    (wait) => wait.id === target.id && wait.run === target.run && canCancelQuota(wait),
  )
}

/** Check the newest host state, not the screen's frame-delayed copy, before sending a cancellation. */
export function requestQuotaCancel(epoch: number, target: QuotaWait): Promise<{ cancelled: boolean }> | null {
  return canCancelQuotaWait(hostStore.getState(), epoch, target) ? runCommand('quota.cancel', { id: target.id }) : null
}

function remaining(seconds: number): string {
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor(seconds / 60) % 60
  const parts = [hours ? `${hours} hr` : '', minutes ? `${minutes} min` : '', `${seconds % 60} sec`]
  return parts.filter(Boolean).join(' ')
}

export function quotaWaitView(wait: QuotaWait, now: number): { status: string; resetAt: number | null; countdown: string | null } {
  let status: string
  switch (wait.status) {
    case 'waiting': {
      const { resetAt } = wait
      if (resetAt === null || !Number.isFinite(new Date(resetAt).getTime())) {
        status = 'Provider quota limit. Waiting for a reset time.'
        break
      }
      const seconds = Math.ceil((resetAt - now) / 1000)
      return seconds > 0
        ? { status: 'Provider quota limit. Automatic resume scheduled for', resetAt, countdown: remaining(seconds) }
        : { status: 'Quota reset time reached. Waiting for the host.', resetAt: null, countdown: null }
    }
    case 'blocked':
      status = 'Provider quota limit. Waiting for availability or approval.'
      break
    case 'unknown':
      status = 'Provider quota limit. The reset time is unknown, so Hobkin won’t retry on its own.'
      break
    case 'exhausted':
      status = 'Provider quota limit. Hobkin ran out of retries and won’t retry again.'
      break
    case 'unsafe':
      status = 'Provider quota limit. Hobkin can’t safely resume this turn and won’t retry on its own.'
      break
  }
  return { status, resetAt: null, countdown: null }
}
