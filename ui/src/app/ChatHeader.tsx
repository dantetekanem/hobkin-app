import { useEffect, type CSSProperties } from 'react'
import { Brain, History, Moon, Settings2, Sun } from 'lucide-react'
import { Mark } from '@/components/Mark.tsx'
import { MARK_BOX, PET_FOOT_Y, PET_TOP, isPet } from '@/avatar/pets.ts'
import { usePetChoice } from '@/avatar/use-pet.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { cn } from '@/lib/utils.ts'
import { useConnection, useHasHost } from '@/lib/host/index.ts'
import { toggleMind } from '@/features/main-agent/route.ts'
import { MicReadyButton } from '@/features/voice/AudioNoteDraft.tsx'
import { useVoice } from '@/features/voice/store.ts'
import { Spotlight } from './Spotlight.tsx'
import { originOf, toggleTheme, useTheme } from './theme.ts'
import { useView } from './view-store.ts'

/** The strip's four round buttons: one size, one hover and one press. One that is on stays lit. */
const round = (on = false) =>
  cn(
    'no-drag grid size-8 place-items-center rounded-full outline-offset-0 transition-[transform,background-color,color] duration-[140ms] ease-out hover:bg-surface-2 hover:text-foreground active:scale-[0.97]',
    on ? 'bg-surface-2 text-foreground' : 'text-muted-foreground',
  )

/** Space Grotesk's capital height, in em: how tall the H of the name stands. */
const CAP_EM = 0.7

/**
 * The mark's box that draws this pet, from its top to its feet, as tall as the H, in em of the name's size. A custom
 * pet is measured as Ears, whose part it reshapes.
 */
const markSize = (pet: string) => `${(CAP_EM * MARK_BOX.size) / (PET_FOOT_Y - PET_TOP[isPet(pet) ? pet : 'ears'])}em`

/** The box goes a little below the feet. This share of its height brings them down to its bottom edge. */
const FOOT_GAP = `${((MARK_BOX.y + MARK_BOX.size - PET_FOOT_Y) * 100) / MARK_BOX.size}%`

/**
 * The strip above the chat. The window is dragged by it. It holds the wordmark in its middle, the button that veils the chat
 * with earlier conversations, the theme switch and, last, the dot for the link to Hobkin. The spotlight (Command+K) is drawn from here, over the whole window.
 */
export function ChatHeader() {
  const theme = useTheme()
  const pet = usePetChoice()
  const historyOpen = useView((view) => view.veil === 'history')
  const openVeil = useView((view) => view.openVeil)
  const closeVeil = useView((view) => view.closeVeil)
  const toggleSettings = useView((view) => view.toggleSettings)
  const settingsOpen = useView((view) => view.screen === 'settings')
  const mindOpen = useView((view) => view.screen === 'mind')
  const hasHost = useHasHost()
  const loadVoiceConfig = useVoice((state) => state.loadConfig)
  useEffect(() => {
    if (hasHost) void loadVoiceConfig()
  }, [hasHost, loadVoiceConfig])
  // The dot says how the window is linked to Hobkin: live, looking, or not at all. Away from live it says so in a word.
  const connection = useConnection()
  const said = connection.detail ? `${connection.label}. ${connection.detail}` : connection.label
  const word = connection.status === 'live' || connection.status === 'sample' ? null : connection.label

  return (
    <header data-tauri-drag-region className="select-none-chrome relative z-20 grid h-12 shrink-0 grid-cols-[1fr_auto_1fr] items-center pr-2 pl-4">
      {/* The first column keeps clear of the traffic lights, so a narrow chat moves the wordmark right, never under them. */}
      <div data-tauri-drag-region className="min-w-[calc(var(--titlebar-inset,16px)-28px)] self-stretch" />
      <div data-tauri-drag-region="deep" className="flex items-baseline gap-2">
        {/* The pet is the H's height and stands on the name's baseline. The margin keeps its box from pushing the name off center. */}
        <span
          className="-mt-1.5 flex text-[19px] empty:hidden [&>svg]:size-(--pet)"
          style={{ '--pet': markSize(pet), transform: `translateY(${FOOT_GAP})` } as CSSProperties}
        >
          <Mark />
        </span>
        <span className="wordmark text-[19px]">Hobkin</span>
      </div>
      <div data-tauri-drag-region className="flex items-center justify-end gap-1 self-stretch">
        <MicReadyButton target="main" compact />
        {/* Hobkin's mind: the main agent at work, on the canvas beside the chat. */}
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleMind}
                aria-label="Hobkin's mind"
                aria-pressed={mindOpen}
                className={round(mindOpen)}
              />
            }
          >
            <Brain className="size-4" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>
            Hobkin's mind <Kbd>⌘J</Kbd>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => (historyOpen ? closeVeil() : openVeil('history'))}
                aria-label="History"
                aria-pressed={historyOpen}
                className={round(historyOpen)}
              />
            }
          >
            <History className="size-4" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>
            History <Kbd>⌘Y</Kbd>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleSettings}
                aria-label="Settings"
                aria-pressed={settingsOpen}
                className={round(settingsOpen)}
              />
            }
          >
            <Settings2 className="size-4" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>
            Settings <Kbd>⌘,</Kbd>
          </TooltipContent>
        </Tooltip>
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={(event) => toggleTheme(originOf(event.currentTarget))}
                aria-label={theme === 'dark' ? 'Switch to light theme' : 'Switch to dark theme'}
                className={round()}
              />
            }
          >
            {theme === 'dark' ? <Sun className="size-4" aria-hidden="true" /> : <Moon className="size-4" aria-hidden="true" />}
          </TooltipTrigger>
          <TooltipContent>{theme === 'dark' ? 'Light theme' : 'Dark theme'}</TooltipContent>
        </Tooltip>
        <span
          title={said}
          aria-label={said}
          className={cn(
            'mx-1.5 size-1.5 shrink-0 rounded-full transition-colors duration-[450ms] ease-[ease]',
            connection.status === 'live' ? 'bg-ok' : connection.status === 'offline' ? 'bg-bad' : 'bg-border-strong',
          )}
        />
        {word ? (
          <span aria-hidden="true" className="text-[12px] text-muted-foreground">
            {word}
          </span>
        ) : null}
      </div>
      <Spotlight />
    </header>
  )
}
