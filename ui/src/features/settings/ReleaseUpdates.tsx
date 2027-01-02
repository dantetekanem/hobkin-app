import { Button } from '@/components/ui/button.tsx'
import { checkForUpdates, restartForUpdate, useReleaseUpdate } from '@/features/update/release.ts'
import { appVersion } from '@/lib/build-version.ts'

const descriptions = {
  idle: 'Checking installs the latest signed release if it’s newer. You choose when to restart.',
  checking: 'You can leave Settings while Hobkin checks and installs any update.',
  current: 'Hobkin is up to date.',
}

export function ReleaseUpdates() {
  const update = useReleaseUpdate()
  if (update.state === 'disabled') return null
  const description = update.state === 'ready' ? `Hobkin ${update.version} is ready to use after a restart.`
    : update.state === 'failed' ? update.message : descriptions[update.state]

  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface p-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-[13px] font-medium">Hobkin {appVersion}</p>
        <p role="status" className="mt-1 text-[12px] text-muted-foreground">{description}</p>
      </div>
      {update.state === 'ready' ? (
        <Button type="button" data-stop="" size="sm" onClick={restartForUpdate}>Restart Hobkin</Button>
      ) : (
        <Button type="button" data-stop="" variant="outline" size="sm" disabled={update.state === 'checking'} onClick={checkForUpdates}>
          {update.state === 'checking' ? 'Checking…' : 'Check for Updates'}
        </Button>
      )}
    </div>
  )
}
