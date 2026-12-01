import { TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils.ts'
import './agent-activity.css'

export function CacheMissRow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('aa-glow flex min-w-0 items-center gap-2 rounded-xl bg-warn/10 px-2.5 py-1.5 text-[13px] text-warn-fg [--aa-glow:var(--hb-warn)]', className)}>
      <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}
