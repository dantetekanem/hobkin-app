import { TriangleAlert } from 'lucide-react'
import type { ReactNode } from 'react'
import { cn } from '@/lib/utils.ts'

export function CacheMissRow({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <p className={cn('flex min-w-0 items-center gap-2 text-[13px] text-warn-fg', className)}>
      <TriangleAlert aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  )
}
