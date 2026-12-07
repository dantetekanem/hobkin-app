import { useRef, useState } from 'react'
import type { IntegrationCatalogEntry } from '#shared/protocol/messages.ts'
import { requestCanvasFocus } from '@/app/focus.ts'
import { Hero } from '@/app/Reveal.tsx'
import { useView } from '@/app/view-store.ts'
import { Button } from '@/components/ui/button.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { useScreenInMenu } from '@/features/settings/store.ts'
import { windowPart, windowParts } from '@/integration/registry.ts'
import { partScreens, type PartScreen } from '@/integration/screens.ts'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHost } from '@/lib/host/hooks.ts'
import type { HostState } from '@/lib/host/state.ts'

const ready = (state: HostState) => state.link === 'open' && state.snapshotReady && state.owner?.state === 'live'

function ScreenLink({ screen }: { screen: PartScreen }) {
  const [inMenu, setInMenu] = useScreenInMenu(screen.id)
  return (
    <div className="flex flex-col gap-2">
      {screen.line && <p className="text-[13px] text-muted-foreground">{screen.line}</p>}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <Button data-key-stop="" aria-label={`Open ${screen.label}`} onClick={() => {
          useView.getState().openPartScreen(screen.id)
          requestCanvasFocus()
        }}>Open {screen.label}</Button>
        <label className="flex items-center gap-3 font-heading text-[13px] font-medium">
          Show in the menu
          <Switch aria-label={`Show ${screen.label} in the menu`} checked={inMenu} onCheckedChange={setInMenu} data-key-stop="" />
        </label>
      </div>
    </div>
  )
}

/** Unlike a part's own card, this stays mounted when the part stops. */
function RunningSwitch({ entry, home, connected }: { entry: IntegrationCatalogEntry; home: string | null; connected: boolean }) {
  const { id, name, running } = entry
  const sending = useRef(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<{ entry: IntegrationCatalogEntry; message: string } | null>(null)
  const change = async (next: boolean) => {
    if (!connected || sending.current || next === running) return
    // The screen follows a paced mirror. Never act on a home or runtime state that has already changed.
    const current = hostStore.getState()
    if (!ready(current) || current.home !== home || current.integrationCatalog?.find(row => row.id === id)?.running !== running) return
    sending.current = true
    setBusy(true)
    setFailure(null)
    try {
      await runCommand('integrations.setRunning', { id, running: next })
    } catch (error) {
      setFailure({ entry, message: error instanceof Error ? error.message : String(error) })
    } finally {
      sending.current = false
      setBusy(false)
    }
  }
  return (
    <div className="flex flex-col gap-2 px-5 pb-5">
      <label className="flex items-center justify-between gap-3 font-heading text-[13px] font-medium">
        {busy ? 'Saving…' : running ? 'Running' : 'Paused'}
        <Switch data-key-stop="" aria-label={`Run ${name}`} checked={running} disabled={!connected} aria-disabled={!connected || busy} readOnly={busy} onCheckedChange={change} />
      </label>
      {!connected && <p className="text-[13px] text-muted-foreground">Connect to a running host to change this setting.</p>}
      {failure?.entry === entry && <p role="alert" className="text-[13px] text-bad-fg">{failure.message}</p>}
    </div>
  )
}

export function InstalledIntegrations({ still }: { still: boolean }) {
  const catalog = useHost(state => state.integrationCatalog)
  const home = useHost(state => state.home)
  const connected = useHost(ready)
  useHost(state => state.reviewedScreens)
  const screens = partScreens()
  // Sample and older hosts have no runtime switch. Keep their bundled cards and any reviewed page links.
  const fallback = () => [
    ...windowParts().filter(part => part.card).map(part => part.manifest),
    ...screens.filter(screen => !windowPart(screen.integration)).map(screen => ({ id: screen.integration, name: screen.integration, line: '' })),
  ].filter((entry, at, all) => all.findIndex(other => other.id === entry.id) === at)
  const entries = catalog ?? fallback()
  if (!entries.length) return null
  return (
    <Hero>
      <section aria-label="Full integrations" className="flex flex-col gap-4">
        <header>
          <h2 className="font-heading text-[26px] leading-tight font-semibold tracking-[-0.025em]">Full integrations</h2>
          <p className="mt-1 max-w-[72ch] text-[13px] text-muted-foreground">{catalog ? 'Pausing stops an integration and hides its screens. Your menu choices are kept.' : 'Open an integration’s own page in hobkin.'}</p>
        </header>
        {entries.map(entry => {
          const runtime = catalog?.find(row => row.id === entry.id)
          const Card = runtime?.running === false ? undefined : windowPart(entry.id)?.card
          const links = screens.filter(screen => screen.integration === entry.id)
          return (
            <section key={`${home}:${entry.id}`} aria-label={entry.name} className="flex flex-col rounded-[28px] bg-background">
              {Card ? <Card still={still} /> : (
                <div className="flex flex-col gap-3 p-5">
                  <div>
                    <h3 className="font-heading text-[22px] font-semibold">{entry.name}</h3>
                    {entry.line && <p className="text-[13px] text-muted-foreground">{entry.line}</p>}
                  </div>
                  {links.map(screen => <ScreenLink key={screen.id} screen={screen} />)}
                </div>
              )}
              {runtime && <RunningSwitch entry={runtime} home={home} connected={connected} />}
            </section>
          )
        })}
      </section>
    </Hero>
  )
}
