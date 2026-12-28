import { useSyncExternalStore } from 'react'
import { Rise } from '@/app/Reveal.tsx'
import { RunningSwitch } from '@/features/integrations/InstalledIntegrations.tsx'
import { subscribeWindowParts, windowPart } from '@/integration/registry.ts'
import { useHost } from '@/lib/host/hooks.ts'

const conferenceSettings = () => windowPart('conference-room')?.settings

export function ConferenceRoomTile() {
  const entry = useHost(state => state.integrationCatalog?.find(row => row.id === 'conference-room' && row.experimental === true))
  const home = useHost(state => state.home)
  const SettingsPanel = useSyncExternalStore(subscribeWindowParts, conferenceSettings, conferenceSettings)

  return (
    <Rise>
      <section aria-label="Conference Room" tabIndex={-1} data-part="card" className="flex flex-col gap-3 rounded-3xl bg-background p-5">
        <header>
          <h2 className="eyebrow">Conference Room</h2>
          <p className="mt-1 font-heading text-[20px] leading-tight font-semibold tracking-[-0.022em]">Experimental feature</p>
        </header>
        <p className="text-[13px] text-muted-foreground">
          Agents discuss a topic without editing files. After a decision, each can resume work you’ve already approved in its own chat. Finish or stop the conference before turning this off. Your history stays here.
        </p>
        {entry?.running && <p className="text-[13px] text-muted-foreground">You can invite agents from the room now. The main chat gets the invitation tool when you reopen Hobkin.</p>}
        {entry
          ? <RunningSwitch key={`${home}:${entry.id}`} entry={entry} home={home} />
          : <p className="text-[13px] text-muted-foreground">Conference Room is not available on this host.</p>}
        {entry?.running && SettingsPanel ? <SettingsPanel /> : null}
      </section>
    </Rise>
  )
}
