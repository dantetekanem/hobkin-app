import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'
import '../../proofs/proofs.css'
import type { Tone } from '../../proofs/run/run-view.ts'
import { firstToLook, pressRow, rowWords } from '../proof/beside.ts'
import { useSession, useSessionStore } from '../state/context.tsx'
import type { ModelRow } from '../story/node-models.ts'

const DOT: Readonly<Record<Tone, string>> = { ok: 'bg-ok-fg', bad: 'bg-bad-fg', warn: 'bg-warn-fg', live: 'pf-pulse bg-sun', quiet: 'bg-muted-foreground' }
const WORDS: Readonly<Record<Tone, string>> = { ok: 'text-foreground', bad: 'text-bad-fg', warn: 'text-warn-fg', live: 'text-foreground', quiet: 'text-muted-foreground' }

/**
 * The change's TLA+ model checks in the panel (050-tla-proofs; the user, 2026-11-21: "i want the TLA+ proof to be
 * accessed from the sidebar, easily"): one row for each model, its file over what TLC said of it at the reviewed head
 * and its states. A row with a run opens it beside the review (spec 053), and T opens the priority run.
 */
export function ModelChecks({ rows, heading }: { rows: readonly ModelRow[]; heading: string }) {
  const store = useSessionStore()
  const open = useSession((session) => session.proof)
  const keyed = firstToLook(rows)

  return (
    <div className="flex flex-col gap-0.5">
      <h3 className={heading}>TLA+ model checks</h3>
      <ul className="-mx-2 flex flex-col [overflow-wrap:anywhere]">
        {rows.map((row) => {
          const parts = (
            <>
              <span aria-hidden="true" className={cn('size-2 shrink-0 rounded-full', DOT[row.tone])} />
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="font-mono text-[13px] leading-5">{row.file}</span>
                <span className={cn('text-[14px] leading-5', WORDS[row.tone])}>{row.said}</span>
              </span>
            </>
          )
          const run = row.run
          const from = `row:${row.spec}`
          const words = run ? rowWords(open, run) : null
          return (
            <li key={row.spec}>
              {run ? (
                <button
                  type="button"
                  data-stop
                  data-proof-from={from}
                  aria-expanded={words === 'Close run'}
                  title={`${row.file}: ${row.said}. hobkin ran this check itself. ${words === 'Close run' ? 'Open beside the review: press to close it (Esc).' : 'Opens it beside the review.'}`}
                  onClick={() => pressRow(store.getState(), run, from)}
                  className={cn('rv-matter flex w-full min-w-0 items-center gap-2 rounded-lg px-2 py-1 text-left', words === 'Close run' && 'bg-secondary')}
                >
                  {parts}
                  <span className="flex shrink-0 items-center gap-1 font-heading text-[12.5px] font-semibold text-muted-foreground">
                    {words === 'Close run' ? 'Close proof' : 'Open proof'}
                    {run === keyed ? <Kbd>T</Kbd> : null}
                  </span>
                </button>
              ) : (
                <div className="flex min-w-0 items-center gap-2 px-2 py-1" title={`${row.file}: ${row.said}. No run details are available here.`}>
                  {parts}
                </div>
              )}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
