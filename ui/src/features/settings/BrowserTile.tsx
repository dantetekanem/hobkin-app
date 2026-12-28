import { useEffect } from 'react'
import { Switch } from '@/components/ui/switch.tsx'
import { useHasHost, useHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { NATIVE_BROWSER_SAYS, nativeBrowserValue, useNativeBrowser } from './native-browser.ts'
import { Tile } from './SettingsScreen.tsx'

/**
 * Opt-in toggle for Hobkin's built-in native Canvas browser. Defaults to off so other computers let Pi and other
 * agents fall back to Chrome and their own default tooling.
 */
export function BrowserTile() {
  const hasHost = useHasHost()
  const browserRunning = useHost((state) => state.integrationCatalog?.find((row) => row.id === 'browser')?.running)
  const on = useNativeBrowser((state) => state.on)
  const problem = useNativeBrowser((state) => state.problem)

  useEffect(() => {
    if (hasHost) void useNativeBrowser.getState().load()
  }, [hasHost, browserRunning])

  const line = !hasHost
    ? 'Hobkin keeps this switch, and the host is not connected.'
    : problem ??
      (on === true
        ? 'New agent turns use Hobkin’s Canvas browser. Reopen or restart to update the current main chat.'
        : 'Off by default so other computers stay on Chrome and each agent’s default tooling.')

  return (
    <Tile name="Browser" value={nativeBrowserValue(on)} className="col-span-6 @max-[820px]:col-span-2">
      <label className="flex flex-1 items-start gap-3">
        <Switch
          checked={on === true}
          disabled={!hasHost || on === null}
          onCheckedChange={(next) => void useNativeBrowser.getState().turn(next)}
          data-stop=""
          className="mt-0.5"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium">Use native Hobkin browser · Experimental</span>
          <span className="block text-[12px] leading-snug text-muted-foreground">{NATIVE_BROWSER_SAYS}</span>
        </span>
      </label>
      <p role="status" className={cn('min-h-lh text-[12px] leading-snug', hasHost && problem ? 'text-destructive' : 'text-muted-foreground')}>
        {line}
      </p>
    </Tile>
  )
}
