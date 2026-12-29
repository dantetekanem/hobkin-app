import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog.tsx'
import { useHost } from '@/lib/host/index.ts'
import { NeedsReview } from './NeedsReview.tsx'

/** Opening only checks the connected Mac. The existing private sign-in belongs to that host and dialog alone. */
export function GitHubSetup() {
  const session = useHost(state => state.link === 'open' && state.home ? `${state.epoch}:${state.home}` : null)
  if (!session) return null
  return (
    <Dialog key={session}>
      <DialogTrigger render={<Button data-stop="" data-key-stop="" variant="outline" size="sm" />}>Set up GitHub</DialogTrigger>
      <DialogContent className="sm:max-w-[480px]">
        <DialogHeader>
          <DialogTitle>Set up GitHub</DialogTitle>
        </DialogHeader>
        <NeedsReview only="gh">
          <DialogClose render={<Button size="lg" />}>Done</DialogClose>
        </NeedsReview>
      </DialogContent>
    </Dialog>
  )
}
