export type Offer = { state: 'offer'; version: string; revision: number }
export type UpdateSnapshot =
  | Offer
  | { state: 'idle' | 'current'; revision: number }
  | { state: 'installing' | 'ready'; version: string; revision: number }
  | { state: 'failed'; message: string; revision: number }

/** A bare version is ambiguous: never promote an offer to ready. */
export function readUpdate(value: unknown): UpdateSnapshot | null {
  if (!value || typeof value !== 'object') return null
  const { state, revision, version, message } = value as Record<string, unknown>
  if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0) return null
  if (state === 'idle' || state === 'current') return { state, revision }
  if (state === 'failed' && typeof message === 'string') return { state, message, revision }
  if ((state === 'offer' || state === 'installing' || state === 'ready') &&
    typeof version === 'string' && /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/.test(version)) {
    return { state, version, revision }
  }
  return null
}

interface UpdateWatchDeps {
  status: () => Promise<unknown>
  onChange: (listener: (payload: unknown) => void) => Promise<() => void>
  show: (snapshot: UpdateSnapshot) => boolean | void
}

export function watchUpdate({ status, onChange, show }: UpdateWatchDeps): () => void {
  let stopped = false
  let revision = -1
  const receive = (payload: unknown) => {
    const update = readUpdate(payload)
    if (!stopped && update && update.revision > revision && show(update) !== false) revision = update.revision
  }
  let unlisten: (() => void) | null = null
  // Register before reading so an offer or install cannot fall between the two.
  const read = () => { if (!stopped) void status().then(receive, () => {}) }
  onChange(receive).then((stop) => {
    if (stopped) return stop()
    unlisten = stop
    read()
  }, read)
  return () => {
    stopped = true
    unlisten?.()
  }
}
