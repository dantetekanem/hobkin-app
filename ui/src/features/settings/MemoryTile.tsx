import { Button } from '@/components/ui/button.tsx'
import { useView } from '@/app/view-store.ts'

/** The way into Memory, a page of its own under Settings (`057-shared-memory`). */
export function MemorySection() {
  const togglePage = useView((view) => view.togglePage)
  return (
    <section className="flex flex-col items-start gap-2">
      <h3 className="font-heading text-[16px] font-semibold">What hobkin remembers</h3>
      <p className="flex-1 text-[13px] text-muted-foreground">
        Review what hobkin knows about you and your projects. See where a fact came from, add one, correct it or forget it.
      </p>
      <Button variant="outline" data-stop="" data-opens="memory" onClick={() => togglePage('memory')}>
        Open memory
      </Button>
    </section>
  )
}
