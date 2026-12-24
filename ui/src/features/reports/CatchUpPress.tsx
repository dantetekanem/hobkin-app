import { Newspaper } from 'lucide-react'
import { memo, useState } from 'react'
import { cn } from '@/lib/utils.ts'
import { catchUpOffered } from './briefing.ts'
import { askCatchUp } from './catch-up.ts'
import { useReports } from './store.ts'

/**
 * Catch me up (069-report-catch-up), placed on Home beside the status chips whenever unread reports can be
 * summarised. Clicking starts a catch-up and shows hobkin's answer inline in place of the chip.
 */
export const CatchUpChip = memo(function CatchUpChip() {
  const sample = useReports((state) => state.sample)
  const offered = useReports((state) => catchUpOffered(state.inbox.reports, state.inbox.read))
  const [asking, setAsking] = useState(false)
  const [said, setSaid] = useState<{ line: string; refused: boolean } | null>(null)

  if (!offered && !said) return null
  if (said) {
    return (
      <li>
        <p role="status" className={cn('flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-xs', said.refused ? 'text-warn-fg' : 'text-muted-foreground')}>
          <Newspaper className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="max-w-[360px] truncate" title={said.line}>
            {said.line}
          </span>
        </p>
      </li>
    )
  }

  return (
    <li>
      <button
        type="button"
        disabled={asking}
        data-tip-use="catch-up"
        onClick={async () => {
          setAsking(true)
          setSaid(await askCatchUp(sample))
        }}
        className="flex min-h-8 items-center gap-1.5 rounded-full border border-border bg-surface px-3 text-xs font-medium text-foreground transition-colors hover:border-border-strong disabled:opacity-60"
      >
        <Newspaper className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
        {asking ? 'Starting…' : 'Catch me up'}
      </button>
    </li>
  )
})
