import { useEffect, useState } from 'react'
import type { WholeQueue, WorkState } from '#shared/protocol/work.ts'
import { runCommand, useHost } from '@/lib/host/index.ts'
import { queueSignature } from './queue-sheet.ts'

type QueueAnswer = { key: string; queue: WholeQueue | null }

/** Only the matching, complete read can establish emptiness. The status is a preview, even when filtered. */
export function useWholeQueue(open: boolean, work: Pick<WorkState, 'queue' | 'queued'>, live: boolean) {
  const source = useHost(state => JSON.stringify([state.home, state.epoch]))
  const [attempt, setAttempt] = useState(0)
  const [answer, setAnswer] = useState<QueueAnswer | null>(null)
  const key = JSON.stringify([source, queueSignature(work.queue, work.queued), attempt])

  useEffect(() => {
    setAnswer(null)
    if (!open || !live) return
    let current = true
    runCommand('work.queue.all', {}).then(
      queue => { if (current) setAnswer({ key, queue }) },
      () => { if (current) setAnswer({ key, queue: null }) },
    )
    return () => { current = false }
  }, [open, live, key])

  const result = answer?.key === key ? answer.queue : undefined
  return {
    rows: result?.rows ?? work.queue,
    total: result?.queued ?? work.queued,
    complete: !live || Boolean(result),
    failed: live && result === null,
    retry: () => setAttempt(n => n + 1),
  }
}
