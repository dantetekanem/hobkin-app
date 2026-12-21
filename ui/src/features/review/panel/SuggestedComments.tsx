import { useStore } from 'zustand'
import { cn } from '@/lib/utils.ts'
import { useReviewSuggestions } from '../state/context.tsx'

/** These are optional review comments, separate from the reviewer's own notes and from the verdict. */
export function SuggestedComments({ className, disabled = false }: { className?: string; disabled?: boolean }) {
  const selection = useReviewSuggestions()
  const drafts = useStore(selection, (state) => state.drafts)
  if (!drafts) return null
  return (
    <fieldset disabled={disabled} className={cn('min-w-0', className)}>
      <legend className="font-heading text-[13px] font-semibold">Suggested comments</legend>
      <p className="pb-1 text-[12.5px] text-muted-foreground">{drafts.ids.length} of {drafts.items.length} selected for review actions that send comments.</p>
      <ul className="rv-scroll flex max-h-[min(230px,32vh)] flex-col gap-1 overflow-y-auto">
        {drafts.items.map(({ id, level, path, line, side, text }) => (
          <li key={id}>
            <label className="flex items-start gap-2 rounded-lg bg-secondary/60 px-2 py-1.5 text-[13px] leading-snug">
              <input type="checkbox" data-review-comment-checkbox className="mt-0.5 size-4 shrink-0 accent-primary focus-visible:outline-2 focus-visible:outline-ring"
                checked={drafts.ids.includes(id)} onChange={(event) => selection.toggle(id, event.currentTarget.checked)} />
              <span className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                <span className="block text-[11.5px] text-muted-foreground">
                  <span className={level === 'high' ? 'font-semibold text-bad-fg' : 'font-semibold text-warn-fg'}>{level === 'high' ? 'High' : 'Medium'}</span>
                  {' · '}<span className="font-mono">{path}:{line}</span>{side === 'deleted' ? ' · Deleted' : ''}
                </span>
                <span className="whitespace-pre-wrap">{text}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
    </fieldset>
  )
}
