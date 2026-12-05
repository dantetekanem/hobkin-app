import { X } from 'lucide-react'
import { Markdown } from '@/features/chat/markdown.ts'
import type { CommandAnswer } from './use-agent-slash.ts'

/**
 * Claude Code's answer to an info command, such as /usage or /context, over an agent's message box until the user
 * closes it or runs another (079-claude-code-commands). It is the user's alone: the agent never reads it. Claude Code
 * writes some answers as Markdown tables and others as plain lines, which keep their breaks.
 */
export function CommandAnswerCard({ answer, onClose }: { answer: CommandAnswer; onClose: () => void }) {
  const who = answer.source === 'antigravity' ? 'Antigravity' : 'Claude Code'
  return (
    <section aria-label={`${who}'s answer to ${answer.command}`} className="mb-2 max-h-[45vh] overflow-y-auto rounded-2xl border border-border bg-surface px-4 pt-2 pb-3 shadow-panel">
      <div className="mb-1 flex items-center gap-2">
        <span className="eyebrow min-w-0 flex-1 truncate">{answer.command} · {who}</span>
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close the answer to ${answer.command}`}
          className="grid size-6 shrink-0 place-items-center rounded-full text-muted-foreground transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 hover:text-foreground"
        >
          <X className="size-3.5" aria-hidden="true" />
        </button>
      </div>
      <div className="text-[13px] leading-5">
        <Markdown text={answer.text} />
      </div>
    </section>
  )
}
