/** Advisory snapshot from a CI provider, not a claim that required checks or tests all ran. */
export interface ReviewCi {
  head: string
  state: 'pending' | 'passed' | 'failed' | 'unavailable' | 'stale'
  total: number
  running: number
  failed: string[]
}

export const unavailableCi = (head: string): ReviewCi => ({ head, state: 'unavailable', total: 0, running: 0, failed: [] })

/** A provider must identify the candidate and report internally consistent counts. */
export function validatedCi(result: unknown, head: string): ReviewCi {
  const unavailable = unavailableCi(head)
  if (!result || typeof result !== 'object') return unavailable
  const ci = result as Partial<ReviewCi>
  if (typeof ci.head !== 'string') return unavailable
  if (ci.head !== head) return { ...unavailable, state: 'stale' }
  if (ci.state === 'stale') return { ...unavailable, state: 'stale' }
  const { state, total, running, failed } = ci
  if (
    typeof total !== 'number' || !Number.isSafeInteger(total) || total < 0 ||
    typeof running !== 'number' || !Number.isSafeInteger(running) || running < 0 || running > total ||
    !Array.isArray(failed) || failed.length > total || !failed.every((name) => typeof name === 'string' && name.length > 0)
  ) return unavailable
  if (state === 'passed' && total > 0 && running === 0 && failed.length === 0) return { head, state, total, running, failed }
  if (state === 'pending' && failed.length === 0 && (total === 0 || running > 0)) return { head, state, total, running, failed }
  if (state === 'failed' && failed.length > 0) return { head, state, total, running, failed }
  return unavailable
}
