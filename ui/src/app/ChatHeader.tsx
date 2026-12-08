import { useEffect } from 'react'
import { AudioLines, Brain, History, Moon, Settings2, Sun } from 'lucide-react'
import { Mark } from '@/components/Mark.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip.tsx'
import { cn } from '@/lib/utils.ts'
import { useConnection, useHasHost } from '@/lib/host/index.ts'
import { toggleMind } from '@/features/main-agent/route.ts'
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

/**
 * The strip above the chat. The window is dragged by it. It holds the wordmark, the button that veils the chat
 * with earlier conversations, and the theme switch. The spotlight (Command+K) is drawn from here, over the whole window.
 */
export function ChatHeader() {
  const theme = useTheme()
  const historyOpen = useView((view) => view.veil === 'history')
  const openVeil = useView((view) => view.openVeil)
  const closeVeil = useView((view) => view.closeVeil)
  const toggleSettings = useView((view) => view.toggleSettings)
  const settingsOpen = useView((view) => view.screen === 'settings')
  const mindOpen = useView((view) => view.screen === 'mind')
  const hasHost = useHasHost()
  const voiceEnabled = useVoice((state) => state.enabled)
  const voiceOpen = useVoice((state) => state.open)
  const toggleVoice = useVoice((state) => state.toggle)
  const loadVoiceConfig = useVoice((state) => state.loadConfig)
  useEffect(() => {
    if (hasHost) void loadVoiceConfig()
  }, [hasHost, loadVoiceConfig])
  // The dot says how the window is linked to hobkin: live, looking, or not at all. Away from live it says so in a word.
  const connection = useConnection()
  const said = connection.detail ? `${connection.label}. ${connection.detail}` : connection.label
  const word = connection.status === 'live' || connection.status === 'sample' ? null : connection.label

  return (
    <header data-tauri-drag-region className="select-none-chrome relative z-20 flex h-12 shrink-0 items-center gap-1 pr-2 pl-[var(--titlebar-inset,16px)]">
      <div data-tauri-drag-region className="flex items-center gap-2">
        <Mark size={20} />
        <span className="wordmark text-[19px]">hobkin</span>
        <span
          title={said}
          aria-label={said}
          className={cn(
            'ml-0.5 size-1.5 rounded-full transition-colors duration-[450ms] ease-[ease]',
            connection.status === 'live' ? 'bg-ok' : connection.status === 'offline' ? 'bg-bad' : 'bg-border-strong',
          )}
        />
        {word ? (
          <span aria-hidden="true" className="text-[12px] text-muted-foreground">
            {word}
          </span>
        ) : null}
      </div>
      <div data-tauri-drag-region className="flex-1 self-stretch" />
      {voiceEnabled ? (
        <Tooltip>
          <TooltipTrigger
            render={
              <button
                type="button"
                onMouseDown={(event) => event.preventDefault()}
                onClick={toggleVoice}
                aria-label="Voice mode"
                aria-pressed={voiceOpen}
                className={round(voiceOpen)}
              />
            }
          >
            <AudioLines className="size-4" aria-hidden="true" />
          </TooltipTrigger>
          <TooltipContent>
            Voice mode <Kbd>⌃⌘E</Kbd>
          </TooltipContent>
        </Tooltip>
      ) : null}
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
      <Spotlight />
    </header>
  )
}
