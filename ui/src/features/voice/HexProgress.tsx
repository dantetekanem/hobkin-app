import { useHost } from '@/lib/host/index.ts'

/** Subscribe here, not on the whole Mac review: bytes never invalidate another program's controls. */
export function HexProgress() {
  const progress = useHost(state => state.hexProgress)
  if (progress === 'verifying') return <span role="status">Verifying…</span>
  return (
    <span className="inline-flex items-center gap-2 tabular-nums" role="progressbar" aria-label="Downloading Hex" aria-valuenow={progress}>
      {progress === undefined ? 'Installing…' : `Downloading ${progress}%`}
      <span aria-hidden="true" className="h-1.5 w-16 overflow-hidden rounded-full bg-foreground/15">
        <span className="block h-full rounded-full bg-foreground" style={{ width: `${progress ?? 0}%` }} />
      </span>
    </span>
  )
}
