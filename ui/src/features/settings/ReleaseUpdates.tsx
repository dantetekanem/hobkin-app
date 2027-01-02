import { Button } from '@/components/ui/button.tsx'
import { checkForUpdates, chooseUpdate, restartForUpdate, updateQuestion, useReleaseUpdate } from '@/features/update/release.ts'
import { appVersion } from '@/lib/build-version.ts'

const descriptions = {
  idle: 'Hobkin checks automatically and asks before downloading an update.',
  checking: 'Checking for a new version…',
  current: 'Hobkin is up to date.',
  declining: 'Dismissing this update…',
}

export function ReleaseUpdates() {
  const update = useReleaseUpdate()
  if (update.state === 'disabled') return null
  const busy = update.state === 'checking' || update.state === 'installing' || update.state === 'declining'
  const description = update.state === 'offer' ? `${updateQuestion} Hobkin ${update.version}`
    : update.state === 'installing' ? `Installing Hobkin ${update.version}…`
    : update.state === 'ready' ? `Hobkin ${update.version} is ready to use after a restart.`
    : update.state === 'failed' ? update.message : descriptions[update.state]

  return (
    <div className="flex w-full flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface p-4">
      <div className="min-w-0 flex-1 basis-64">
        <p className="text-[13px] font-medium">Hobkin {appVersion}</p>
        <p role="status" className="mt-1 text-[12px] text-muted-foreground">{description}</p>
      </div>
      {update.state === 'offer' ? (
        <div className="flex gap-2">
          <Button type="button" data-stop="" size="sm" onClick={() => chooseUpdate(update, 'update')}>Update</Button>
          <Button type="button" data-stop="" variant="outline" size="sm" onClick={() => chooseUpdate(update, 'decline')}>Not now</Button>
        </div>
      ) : update.state === 'ready' ? (
        <Button type="button" data-stop="" size="sm" onClick={() => restartForUpdate(update.version)}>Restart Hobkin</Button>
      ) : (
        <Button type="button" data-stop="" variant="outline" size="sm" disabled={busy} onClick={checkForUpdates}>
          {update.state === 'checking' ? 'Checking…' : 'Check for Updates'}
        </Button>
      )}
    </div>
  )
}
