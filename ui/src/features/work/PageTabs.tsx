import type { ReactNode } from 'react'
import { useStill } from '@/app/still.ts'
import { PageTabStrip, type PageTabsProps } from '@/components/ui/page-tabs.tsx'
export type { PageTab } from '@/components/ui/page-tabs.tsx'

export function PageTabs<Value extends string>(props: PageTabsProps<Value>) {
  const still = useStill()
  return <PageTabStrip {...props} still={still} />
}

const COUNT_TONE = { quiet: 'bg-surface-2 text-muted-foreground', live: 'bg-sun/20 text-sun-fg', ok: 'bg-ok/15 text-ok-fg' } as const

/** A count beside a tab's label, in words ("2 running"). `tone` marks one that wants a look: something running, something ready. */
export function TabCount({ children, tone = 'quiet' }: { children: ReactNode; tone?: keyof typeof COUNT_TONE }) {
  return <span className={`inline-flex h-6 min-w-6 items-center justify-center rounded-full px-2 text-[12.5px] font-semibold whitespace-nowrap tabular-nums ${COUNT_TONE[tone]}`}>{children}</span>
}
