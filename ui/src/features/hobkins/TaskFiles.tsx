import { Files } from 'lucide-react'
import { useState } from 'react'
import { MessageText } from '@/features/chat/markdown.ts'
import { BOX } from '@/features/agent-activity/boxes.ts'
import { ACTIVITY_FRAME, FoldRow, LineCounts, TRANSCRIPT_PROSE } from '@/features/agent-activity/StepView.tsx'
import { replyOffers, taskFilesOf, type Summary } from './task-files.ts'
export { taskFilesOf, taskFilesForTurn } from './task-files.ts'

/** An activity reply can outlive its turn. Only the finished answer owns a shipping action. */
export function renderTaskFilesReply(text: string) {
  const summary = taskFilesOf(text)
  if (!summary) return null
  return <>
    <div className={TRANSCRIPT_PROSE}><MessageText text={summary.text} role="assistant" /></div>
    <TaskFiles summary={summary} />
  </>
}

export function ReplyActions({ reply, action, request }: { reply: string; action?: Summary['action']; request: (text: string, shipping: boolean) => Promise<void> }) {
  const [sent, setSent] = useState(false)
  const [error, setError] = useState('')
  const { options, shipping } = replyOffers(reply, action)
  if (!options.length) return null

  async function send(text: string) {
    setSent(true)
    setError('')
    try {
      await request(text, shipping)
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
      setSent(false)
    }
  }
  return <div className="mt-2 flex flex-wrap gap-2">
    {options.map(text => <button type="button" key={text} disabled={sent} data-chat-inline-offer onClick={() => void send(text)} className="rounded-md border border-border px-2 py-1 hover:bg-secondary disabled:opacity-50">{text}</button>)}
    {error ? <p role="alert" className="text-bad-fg">{error}</p> : null}
  </div>
}

export function TaskFiles({ summary }: { summary: Summary }) {
  const [open, setOpen] = useState(false)
  const { project, branch, files } = summary
  const measured = files.flatMap(({ lines }) => lines && lines !== 'binary' ? [lines] : [])
  const incomplete = files.some(file => file.lines === null)
  const totals = measured.reduce((sum, lines) => ({ added: sum.added + lines.added, removed: sum.removed + lines.removed }), { added: 0, removed: 0 })
  return (
    <section aria-label="Task changes" className="mt-6 mb-2">
      <div className={`${ACTIVITY_FRAME} flex flex-col gap-1.5`}>
        <FoldRow inFrame icon={Files} open={open} onToggle={() => setOpen(!open)}>
          <span className="shrink-0 font-medium">{`${files.length} ${files.length === 1 ? 'file' : 'files'} changed`}</span>
          {measured.length ? <><LineCounts {...totals} />{incomplete && ' (partial)'}</> : null}
          <span className="min-w-0 truncate text-[12px] text-muted-foreground">· {project} · {branch}</span>
        </FoldRow>
        <div hidden={!open} className="pr-2.5 pb-2.5 pl-[32px]">
          {!measured.length && <p className="text-xs text-muted-foreground">{incomplete ? 'Line counts unavailable' : 'Binary files'}</p>}
          {/* Contain the absolute screen-reader labels in LineCounts so offscreen rows can't extend the chat. */}
          <ul {...{ [BOX]: '' }} className="scroll-quiet relative max-h-72 overflow-auto font-mono text-xs">
            {files.map(({ path, status, from, lines }) => (
              <li key={path} className="flex items-baseline gap-2 border-t border-border py-1.5">
                {status && <span className="w-16 shrink-0 font-sans text-muted-foreground">{status}</span>}
                <span className="min-w-0 break-all">{from && `${from} → `}{path}</span>
                {lines === 'binary' ? <span>Binary</span> : lines ? <LineCounts {...lines} /> : <span title="Line counts unavailable">—</span>}
              </li>
            ))}
          </ul>
        </div>
      </div>
    </section>
  )
}
