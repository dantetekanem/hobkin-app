import { Check } from 'lucide-react'
import { memo, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { cn } from '@/lib/utils.ts'
import { shortenPath, totalsOf, type FileRow, type StatusLetter } from './files.ts'

/** The height of each row of the list: what a row says never changes it. */
export const FILE_ROW = 28
/** A character of the list: 12px JetBrains Mono, whose characters are 0.6em wide. */
const CHAR = 12 * 0.6

const STATUS: Record<StatusLetter, { color: string; word: string }> = {
  A: { color: 'text-ok-fg', word: 'Added' },
  M: { color: 'text-sun-fg', word: 'Changed' },
  D: { color: 'text-bad-fg', word: 'Deleted' },
  R: { color: 'text-code-fg', word: 'Renamed' },
}

const count = new Intl.NumberFormat('en-US').format

/**
 * The changed files beside the diff (spec 071), in the story's order, as pi-coder's `/diff` lists them: "N files · +X −Y"
 * on top, and for each its status letter in its color, its path shortened from the left, its added and removed lines in
 * columns, its comments and questions, and a check once it is seen, else a dot while a part of it needs the reviewer. The
 * file shown is marked, with the cursor's accent while the keyboard is here. A click shows a file, and leaves the
 * keyboard where it is.
 */
export const FileList = memo(function FileList({ rows, active, focused, onPick, list, reduced }: {
  rows: readonly FileRow[]
  active: string | null
  /** The keyboard is in the list. */
  focused: boolean
  onPick: (fileId: string) => void
  /** The list's scroller, whose height says how many files a page is. */
  list: RefObject<HTMLDivElement | null>
  reduced: boolean
}) {
  const ruler = useRef<HTMLSpanElement>(null)
  // Measure one path column before paint instead of laying out the entire list twice.
  // Reserve its full height even on that first pass so a restored file can scroll into view.
  const [room, setRoom] = useState<number | null>(null)
  const drawn = room === null ? rows.slice(0, 1) : rows
  // These depend on file facts, not which file is shown. Every column but the path's fits its widest row.
  const { totals, columns } = useMemo(() => {
    const widest = (key: 'additions' | 'deletions' | 'comments' | 'questions') => Math.max(1, ...rows.map((row) => count(row[key]).length))
    return {
      totals: totalsOf(rows),
      columns: [
        '1.2ch',
        'minmax(0,1fr)',
        `${widest('additions') + 1}ch`,
        `${widest('deletions') + 1}ch`,
        `${widest('comments') + widest('questions') + 3.6}ch`,
        '1.9ch',
      ].join(' '),
    }
  }, [rows])

  // Reordering keyed rows moves the ruler ref without remounting the list.
  const rulerId = rows[0]?.file.id
  useLayoutEffect(() => {
    const element = ruler.current
    if (!element) return
    const measure = () => setRoom(Math.max(4, Math.floor(element.clientWidth / CHAR)))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(element)
    return () => observer.disconnect()
  }, [rulerId])

  // The file shown stays in view, with the least scrolling. Every row is as tall as the next.
  const at = rows.findIndex((row) => row.file.id === active)
  const first = useRef(true)
  useLayoutEffect(() => {
    const element = list.current
    if (!element || at < 0) return
    const top = at * FILE_ROW
    const bottom = top + FILE_ROW
    const target = Math.min(top, Math.max(element.scrollTop, bottom - element.clientHeight))
    // Reissue even an in-view target: reversing while the list scrolls must
    // cancel the trip to the previous file before it leaves this one behind.
    element.scrollTo({ top: target, behavior: first.current || reduced ? 'instant' : 'smooth' })
    first.current = false
  }, [at, list, reduced])

  return (
    <div className="cv-files flex min-h-0 min-w-0 flex-col" data-focused={focused} data-still={reduced}>
      <p className="flex h-[34px] shrink-0 items-center gap-1 px-3 font-heading text-[12.5px] font-semibold tabular-nums">
        {count(totals.files)} {totals.files === 1 ? 'file' : 'files'}
        <span className="text-[var(--cv-quiet)]">·</span>
        <span className="text-ok-fg">+{count(totals.additions)}</span>
        <span className="text-bad-fg">−{count(totals.deletions)}</span>
      </p>
      <div ref={list} className="rv-scroll relative min-h-0 flex-1 overflow-y-auto pb-2">
        <ul aria-label="Changed files" style={{ height: rows.length * FILE_ROW }}>
          {drawn.map((row, index) => (
            <FileLine key={row.file.id} row={row} active={row.file.id === active} room={room ?? 18} columns={columns} ruler={index === 0 ? ruler : undefined} onPick={onPick} />
          ))}
        </ul>
        {at >= 0 ? (
          <div aria-hidden="true" className="cv-file-rail" style={{ height: FILE_ROW, transform: `translateY(${at * FILE_ROW}px)` }} />
        ) : null}
      </div>
    </div>
  )
})

/** One file of the list. While moving the active file, only the previous and next rows change. */
const FileLine = memo(function FileLine({ row, active, room, columns, ruler, onPick }: {
  row: FileRow
  active: boolean
  /** Characters the path has room for. */
  room: number
  columns: string
  /** Given to the first row, whose path column the list measures. */
  ruler: RefObject<HTMLSpanElement | null> | undefined
  onPick: (fileId: string) => void
}) {
  const { file } = row
  const status = STATUS[row.letter]
  const renamed = file.oldPath != null && file.oldPath !== file.path
  const short = shortenPath(file.path, room)
  const name = short.lastIndexOf('/') + 1
  const about = [renamed ? `${file.oldPath} → ${file.path}` : file.path, status.word, row.needsYou ? 'a part needs you' : null, row.seen ? 'seen' : null]

  return (
    <li>
      <button
        type="button"
        title={about.filter(Boolean).join(' · ')}
        aria-current={active ? 'true' : undefined}
        data-active={active}
        // The keyboard stays where it is: in the review, with the code view's own keys.
        onMouseDown={(event) => event.preventDefault()}
        onClick={() => onPick(file.id)}
        className="cv-file grid w-full items-center gap-x-[0.5ch] px-2 text-left font-mono text-[12px]"
        style={{ gridTemplateColumns: columns, height: FILE_ROW }}
      >
        <span className={cn('font-semibold', status.color)} aria-label={status.word}>
          {row.letter}
        </span>
        <span ref={ruler} className="min-w-0 truncate">
          <span className="text-[var(--cv-quiet)]">{short.slice(0, name)}</span>
          {short.slice(name)}
        </span>
        <span className={cn('text-right tabular-nums text-ok-fg', row.additions === 0 && 'opacity-40')}>+{count(row.additions)}</span>
        <span className={cn('text-right tabular-nums text-bad-fg', row.deletions === 0 && 'opacity-40')}>−{count(row.deletions)}</span>
        <span className="flex items-center justify-end gap-[0.6ch] text-[11.5px] tabular-nums">
          {row.comments > 0 ? <NoteCount kind="comment" count={row.comments} /> : null}
          {row.questions > 0 ? <NoteCount kind="question" count={row.questions} /> : null}
        </span>
        <span className="flex items-center justify-end">
          {row.seen ? <Check className="size-3.5 text-ok-fg" aria-label="Seen" /> : null}
          {!row.seen && row.needsYou ? <i className="cv-needs" aria-label="A part needs you" /> : null}
        </span>
      </button>
    </li>
  )
})

/** How many comments or questions a file carries, with the square or the diamond the diff's gutter shows them by. */
function NoteCount({ kind, count: notes }: { kind: 'comment' | 'question'; count: number }) {
  return (
    <span className={cn('flex items-center gap-[0.3ch]', kind === 'question' && 'text-sun-fg')} aria-label={`${notes} ${notes === 1 ? kind : `${kind}s`}`}>
      <i className="cv-note" data-kind={kind} />
      {notes}
    </span>
  )
}
