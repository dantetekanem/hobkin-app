import type { Line, Tone } from '#shared/autoresearch/format.ts'
import { cn } from '@/lib/utils.ts'

/**
 * pi's theme colors as pi-autoresearch uses them, in the window's own (_specs/080-autoresearch): success green, warning
 * pi's yellow, error red, accent the code color, and muted and dim the quiet words. They follow the light and dark themes.
 */
const TONE: Record<Tone, string> = {
  title: 'text-foreground',
  text: 'text-foreground',
  muted: 'text-muted-foreground',
  dim: 'text-muted-foreground/70',
  accent: 'text-code-fg',
  success: 'text-ok-fg',
  warning: 'text-sun-fg',
  error: 'text-bad-fg',
  border: 'text-border-strong',
}

/** One of pi-autoresearch's lines, each run of it in its color, and bold where pi-autoresearch makes it bold. */
export function LineText({ line, className }: { line: Line; className?: string }) {
  return (
    <span className={className}>
      {line.map((part, index) => (
        <span key={index} className={cn(TONE[part.tone], (part.bold || part.tone === 'title') && 'font-semibold')}>
          {part.text}
        </span>
      ))}
    </span>
  )
}
