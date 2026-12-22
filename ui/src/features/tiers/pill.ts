import { cn } from '@/lib/utils.ts'

/** A small round choice, as the thinking levels and the review roles' tiers are. `quiet` marks a tier that follows. */
export function pillClass(selected: boolean, quiet = false) {
  return cn(
    'h-6 rounded-full px-2 text-[11px] font-medium outline-offset-0',
    'transition-[background-color,color,transform] duration-[160ms] ease-[ease] active:scale-[0.96]',
    selected ? (quiet ? 'bg-surface-2 text-foreground' : 'bg-primary text-primary-foreground') : 'text-muted-foreground hover:bg-surface-2 hover:text-foreground',
  )
}
