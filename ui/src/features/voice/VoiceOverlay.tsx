import { createPortal } from 'react-dom'
import { AnimatePresence, motion, type Transition } from 'motion/react'
import { Check, Loader2, Mic, MicOff, Pause, Play, RefreshCw, SlidersHorizontal, Square, VolumeX, X } from 'lucide-react'
import { createContext, useContext, useEffect, useLayoutEffect, useRef, useState, type MouseEvent, type RefCallback } from 'react'
import {
  VOICE_NAMES,
  VOICE_PERSONALITY_MAX_CHARS,
  VOICE_PERSONALITY_STARTERS,
  VOICE_PRESETS,
  VOICE_THINKING_LEVELS,
  shortVoiceModelName,
  voicePresetOf,
  type VoicePhase,
} from '#shared/protocol/voice.ts'
import { stillVariants, useStill } from '@/app/still.ts'
import { useView } from '@/app/view-store.ts'
import { useSettingsNav } from '@/features/settings/settings-nav-store.ts'
import { Kbd } from '@/components/ui/kbd.tsx'
import { cn } from '@/lib/utils.ts'
import { VoiceOrb } from './VoiceOrb.tsx'
import { sampleVoiceAudioLevels, useVoice } from './store.ts'

/** Frosted flurry glass blur and translucent tint, descending gracefully over the left conversation pane. */
const FROST_BLUR = 'blur(30px) saturate(160%)'
const FROST_TINT = 0.68
const SHADOW_SKIRT_BLUR = 'blur(3px)'
const SHADOW_SKIRT_MASK = 'linear-gradient(to bottom, rgba(0,0,0,1) 0%, rgba(0,0,0,0.9) 38%, rgba(0,0,0,0.54) 72%, rgba(0,0,0,0) 100%)'
const VOICE_SHEET_RATIO = 0.95
const VOICE_SHEET_RADIUS_PX = 24
const EASE_GLIDE = [0.22, 1, 0.36, 1] as const

const frostArrive: Transition = { duration: 0.72, ease: EASE_GLIDE }
const frostLeave: Transition = { duration: 0.44, ease: EASE_GLIDE }
const sheetArrive: Transition = { type: 'spring', duration: 0.9, bounce: 0.06 }
const sheetLeave: Transition = { duration: 0.42, ease: EASE_GLIDE }
const orbArrive: Transition = { type: 'spring', duration: 0.96, bounce: 0.1, delay: 0.1 }
const dockArrive: Transition = { duration: 0.62, ease: EASE_GLIDE, delay: 0.18 }

/** Something hobkin does for the user while the line stays open. Talking never stops it, so it has its own way to. */
function WorkPill({ label, onCancel }: { label: string; onCancel: () => void }) {
  return (
    <span className="inline-flex items-center gap-1.5 rounded-full border border-indigo-400/45 bg-indigo-400/15 py-0.5 pl-2.5 pr-1 text-[12px] font-medium text-foreground">
      <span role="status" className="inline-flex items-center gap-1.5">
        <Loader2 className="size-3 motion-safe:animate-spin" aria-hidden="true" /> {label}
      </span>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Cancel this request"
        className="grid size-5 place-items-center rounded-full text-muted-foreground transition-[background-color,color] duration-150 ease-out hover:bg-surface/80 hover:text-foreground"
      >
        <X className="size-3" aria-hidden="true" />
      </button>
    </span>
  )
}

function phaseLabel(phase: VoicePhase, detail: string | null): string {
  if (detail && (phase === 'connecting' || phase === 'paused' || phase === 'listening')) return detail
  switch (phase) {
    case 'idle': return 'Ready to start — microphone off'
    case 'connecting': return 'Connecting…'
    case 'listening': return 'Listening'
    case 'thinking': return 'Working…'
    case 'speaking': return 'Speaking'
    case 'paused': return 'Paused'
    case 'error': return 'Voice unavailable'
    default: return ''
  }
}

function ambientWashClass(phase: VoicePhase): string {
  switch (phase) {
    case 'thinking':
      return 'from-[rgba(130,118,255,0.20)] via-[rgba(70,190,255,0.08)] to-transparent'
    case 'speaking':
      return 'from-[rgba(117,250,204,0.22)] via-[rgba(155,175,255,0.10)] to-transparent'
    case 'paused':
      return 'from-[rgba(150,185,220,0.10)] via-transparent to-transparent'
    case 'error':
      return 'from-[rgba(255,105,120,0.14)] via-transparent to-transparent'
    default:
      return 'from-[rgba(117,250,204,0.16)] via-[rgba(130,210,255,0.08)] to-transparent'
  }
}

/** A split/beside page offers the flex area *above* its Talk box to the frame's single sheet. */
export const VoicePaneContext = createContext<{ owner: string | null; ref: RefCallback<HTMLDivElement> } | null>(null)
export function useVoicePaneRef(owner: string | undefined) {
  const pane = useContext(VoicePaneContext)
  return pane && pane.owner === owner ? pane.ref : undefined
}

export const voiceSheetHeight = (areaAboveInput: number) => Math.floor(Math.max(0, areaAboveInput) * VOICE_SHEET_RATIO)

export function voiceShadowSkirt(areaAboveInput: number): { top: number; height: number } {
  const area = Math.max(0, Math.floor(areaAboveInput))
  const sheet = voiceSheetHeight(area)
  const top = Math.max(0, sheet - VOICE_SHEET_RADIUS_PX)
  return { top, height: Math.max(0, area - top) }
}

export function voiceSheetScale(width: number, height: number) {
  return {
    orbSize: Math.max(0, Math.min(312, width - 32, Math.max(48, Math.floor((height - 120) * 0.55)))),
    gap: Math.max(2, Math.min(10, Math.round((height - 150) / 45))),
    transcriptHeight: Math.max(20, Math.min(96, Math.floor(height * 0.13))),
  }
}

export interface VoiceOverlayProps {
  /** Extra top padding when mounted under the window's macOS traffic lights. */
  topInset?: boolean
  /** The active conversation pane, or its exact flex area above Talk in split layouts. */
  mount?: HTMLDivElement
  /** While an agent page is loading, use its eventual width at the left edge of the frame. */
  fallbackWidth?: number
}

/**
 * Translucent flurry-blurred hover screen that descends smoothly above the active conversation,
 * centering the refractive WebGL2 orb with two-way voice controls, live transcript, and tool chips.
 */
export function VoiceOverlay({ topInset = false, mount, fallbackWidth }: VoiceOverlayProps) {
  const still = useStill()
  const open = useVoice((s) => s.open)
  const phase = useVoice((s) => s.phase)
  const statusDetail = useVoice((s) => s.statusDetail)
  const paused = useVoice((s) => s.paused)
  const micMuted = useVoice((s) => s.micMuted)
  const error = useVoice((s) => s.error)
  const errorCode = useVoice((s) => s.errorCode)
  const keySource = useVoice((s) => s.keySource)
  const model = useVoice((s) => s.model)
  const voice = useVoice((s) => s.voice)
  const thinking = useVoice((s) => s.thinking)
  const personality = useVoice((s) => s.personality)
  const opRef = useVoice((s) => s.opRef)
  const transcript = useVoice((s) => s.transcript)
  const tools = useVoice((s) => s.tools)
  const verifyingCompanion = useVoice((s) => Boolean((s as { verifyingCompanion?: boolean }).verifyingCompanion) || s.tools.some((t) => t.name === 'ask_companion' && t.status === 'running'))
  const thinkingBrain = useVoice((s) => Boolean((s as { thinkingBrain?: boolean }).thinkingBrain) || s.tools.some((t) => t.name === 'think' && t.status === 'running'))
  const settingsOpen = useVoice((s) => s.settingsOpen)
  const togglePause = useVoice((s) => s.togglePause)
  const interrupt = useVoice((s) => s.interrupt)
  const cancel = useVoice((s) => s.cancel)
  const end = useVoice((s) => s.end)
  const retry = useVoice((s) => s.retry)
  const start = useVoice((s) => s.start)
  const enabled = useVoice((s) => s.enabled)
  const configLoaded = useVoice((s) => s.configLoaded)
  const canStart = enabled && configLoaded
  const setVoice = useVoice((s) => s.setVoice)
  const setThinking = useVoice((s) => s.setThinking)
  const setPersonality = useVoice((s) => s.setPersonality)
  const setOpRef = useVoice((s) => s.setOpRef)
  const setSettingsOpen = useVoice((s) => s.setSettingsOpen)

  const [personalityDraft, setPersonalityDraft] = useState(personality)
  const transcriptRef = useRef<HTMLDivElement | null>(null)

  const sheetRef = useRef<HTMLDivElement>(null)
  const shadowRef = useRef<HTMLDivElement>(null)
  const [size, setSize] = useState({ width: 360, height: 420 })
  useLayoutEffect(() => {
    const sheet = sheetRef.current
    const pane = sheet?.parentElement
    if (!open || !sheet || !pane) return
    // In normal chat the log ends exactly where the entire Composer (including its status rows) begins.
    // Its own resize accounts for changes to the composer, dock, hints and window, without watching messages.
    const log = pane.matches('[data-chat-side]') ? pane.querySelector('[data-chat-transcript-target="main:main"]') : null
    const measure = () => {
      const shadow = shadowRef.current
      if (log) {
        const area = log.getBoundingClientRect().bottom - pane.getBoundingClientRect().top
        sheet.style.height = `${voiceSheetHeight(area)}px`
        if (shadow) {
          const skirt = voiceShadowSkirt(area)
          shadow.style.top = `${skirt.top}px`
          shadow.style.height = `${skirt.height}px`
        }
      } else {
        sheet.style.height = ''
        if (shadow) {
          shadow.style.top = ''
          shadow.style.height = ''
        }
      }
      const width = sheet.clientWidth, height = sheet.clientHeight
      setSize(prev => prev.width === width && prev.height === height ? prev : { width, height })
    }
    measure()
    const observer = new ResizeObserver(measure)
    if (log) observer.observe(log)
    observer.observe(pane)
    observer.observe(sheet)
    return () => observer.disconnect()
  }, [open, mount])
  const { orbSize, gap, transcriptHeight } = voiceSheetScale(size.width, size.height)

  useEffect(() => {
    setPersonalityDraft(personality)
  }, [personality])

  useEffect(() => {
    const el = transcriptRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [transcript, settingsOpen, mount])

  // Local keyboard conveniences while Voice Mode is open:
  // - Escape closes ONLY Voice Mode's own inline settings drawer (never closes Voice Mode or the open agent).
  // - Space pauses/resumes only when focus is on body or inside the Voice Mode overlay (never while typing or scrolling a Review/Agent).
  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return
      const target = event.target as HTMLElement | null
      const inField = Boolean(target && (target.isContentEditable || target.matches('input, textarea, select')))
      if (event.key === 'Escape') {
        if (useVoice.getState().settingsOpen) {
          event.preventDefault()
          event.stopPropagation()
          setSettingsOpen(false)
        }
        return
      }
      if (event.code === 'Space' && !inField) {
        const onBodyOrVoice = !target || target === document.body || Boolean(target.closest('[data-voice-overlay]'))
        const inControl = Boolean(target?.matches('button, a, [role="button"]'))
        if (!onBodyOrVoice || inControl || !event.isTrusted || useVoice.getState().phase === 'idle') return
        event.preventDefault()
        event.stopPropagation()
        togglePause()
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open, togglePause, setSettingsOpen])

  const handleOrbClick = (event: MouseEvent<HTMLButtonElement>) => {
    if (!event.nativeEvent.isTrusted) return
    if (phase === 'idle') { if (canStart) void start() }
    else if (phase === 'speaking') interrupt()
    else if (phase === 'thinking') cancel()
    else if (phase === 'error') void retry()
    else togglePause()
  }

  const sheet = (
    <AnimatePresence>
      {open ? (
        <motion.div
          key="voice-shadow"
          ref={shadowRef}
          aria-hidden="true"
          data-voice-shadow
          style={{
            width: mount ? undefined : fallbackWidth,
            backdropFilter: SHADOW_SKIRT_BLUR,
            WebkitBackdropFilter: SHADOW_SKIRT_BLUR,
            maskImage: SHADOW_SKIRT_MASK,
            WebkitMaskImage: SHADOW_SKIRT_MASK,
          }}
          className="pointer-events-none absolute inset-x-0 top-[max(0px,calc(95%-24px))] z-[39] h-[min(100%,calc(5%+24px))] bg-gradient-to-b from-background/93 via-background/66 to-transparent"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1, transition: frostArrive }}
          exit={{ opacity: 0, transition: frostLeave }}
        >
          <div className="absolute inset-0 bg-gradient-to-b from-black/58 via-black/32 to-transparent" />
        </motion.div>
      ) : null}
      {open ? (
        <motion.div
          key="voice-overlay"
          ref={sheetRef}
          style={{ width: mount ? undefined : fallbackWidth }}
          role="dialog"
          aria-label="Hobkin Voice Mode"
          data-voice-overlay
          data-ui-drive-overlay="voice"
          className="select-none-chrome absolute inset-x-0 top-0 z-40 flex h-[95%] flex-col overflow-hidden rounded-b-[24px] border-b border-border/70 shadow-[0_12px_26px_-4px_rgba(0,0,0,0.56),0_26px_54px_-6px_rgba(0,0,0,0.48)]"
          initial="away"
          animate="here"
          exit="away"
          variants={{ away: { transition: frostLeave }, here: { transition: frostArrive } }}
        >
          {/* Layer 1: Progressive flurry frost blur (animated independently so backdrop never pops). */}
          <motion.div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0"
            variants={{
              away: { backdropFilter: 'blur(0px) saturate(100%)', transition: frostLeave },
              here: { backdropFilter: FROST_BLUR, transition: frostArrive },
            }}
          />

          {/* Layer 2: Translucent glass tint + subtle ambient aurora wash reacting to phase. */}
          <motion.div
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 bg-background"
            variants={{ away: { opacity: 0, transition: frostLeave }, here: { opacity: FROST_TINT, transition: frostArrive } }}
          />
          <motion.div
            aria-hidden="true"
            className={cn('pointer-events-none absolute inset-0 bg-radial transition-colors duration-500', ambientWashClass(phase))}
            variants={{ away: { opacity: 0, transition: frostLeave }, here: { opacity: 1, transition: frostArrive } }}
          />

          {/* Layer 3: Hover glass sheet descending gracefully from above. */}
          <motion.div
            className={cn(
              'relative flex min-h-0 flex-1 flex-col overflow-y-auto px-3 shadow-[inset_0_1px_0_rgba(255,255,255,0.12)]',
              topInset ? (size.height < 380 ? 'pt-8' : 'pt-12') : 'pt-3',
            )}
            style={{ gap, paddingBottom: gap }}
            variants={stillVariants(
              {
                away: { opacity: 0, transform: 'translateY(-84px) scale(0.965)', transition: sheetLeave },
                here: { opacity: 1, transform: 'translateY(0px) scale(1)', transition: sheetArrive },
              },
              still,
            )}
          >
            {topInset && <div data-tauri-drag-region className="absolute inset-x-0 top-0 h-8" />}
            {/* Top floating status strip */}
            <div className="flex shrink-0 items-center justify-between gap-2">
              <div className="flex min-w-0 items-center gap-2 whitespace-nowrap rounded-full border border-border/60 bg-surface/65 px-2.5 py-1 text-[11px] font-medium text-muted-foreground backdrop-blur-md">
                <span
                  aria-hidden="true"
                  className={cn(
                    'size-1.5 rounded-full transition-colors duration-300',
                    phase === 'listening' && 'bg-emerald-400 shadow-[0_0_8px_rgba(52,211,153,0.9)]',
                    phase === 'speaking' && 'bg-cyan-300 shadow-[0_0_8px_rgba(103,232,249,0.95)]',
                    phase === 'thinking' && 'bg-indigo-400 shadow-[0_0_8px_rgba(129,140,248,0.9)]',
                    phase === 'connecting' && 'bg-amber-300 animate-pulse',
                    phase === 'paused' && 'bg-muted-foreground/60',
                    phase === 'error' && 'bg-rose-400',
                  )}
                />
                <span className="truncate text-foreground/90">{shortVoiceModelName(model)}</span>
                <span className="opacity-75">· {voicePresetOf(voice).label}</span>
                {keySource ? <span className="opacity-65">· {keySource === '1password' ? '1P' : keySource}</span> : null}
              </div>

              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => setSettingsOpen(!settingsOpen)}
                  data-voice-control="settings"
                  aria-label="Voice settings"
                  aria-pressed={settingsOpen}
                  className={cn(
                    'grid size-7 place-items-center rounded-full border border-transparent text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-surface/80 hover:text-foreground active:scale-[0.96]',
                    settingsOpen && 'border-border/60 bg-surface/80 text-foreground',
                  )}
                >
                  <SlidersHorizontal className="size-3.5" aria-hidden="true" />
                </button>
                <button
                  type="button"
                  onClick={end}
                  aria-label="Close voice mode"
                  className="grid size-7 place-items-center rounded-full text-muted-foreground transition-[background-color,color,transform] duration-150 ease-out hover:bg-surface/80 hover:text-foreground active:scale-[0.96]"
                >
                  <X className="size-4" aria-hidden="true" />
                </button>
              </div>
            </div>

            <div className="flex shrink-0 flex-wrap items-center justify-center gap-x-2 gap-y-1 text-center">
              <p role="status" aria-live="polite" className="text-[13px] font-medium tracking-wide text-foreground/90">
                {phase === 'idle' && !canStart ? (configLoaded ? 'Voice disabled — enable in Settings' : 'Voice settings not loaded') : phaseLabel(phase, statusDetail)}
              </p>
              {thinkingBrain && (
                <WorkPill label="Thinking…" onCancel={cancel} />
              )}
              {verifyingCompanion && (
                <WorkPill label="Waiting for chat…" onCancel={cancel} />
              )}
            </div>

            {/* Optional inline settings drawer */}
            <AnimatePresence>
              {settingsOpen ? (
                <motion.div
                  key="voice-settings"
                  data-voice-settings-drawer=""
                  initial={still ? { opacity: 0 } : { opacity: 0, transform: 'translateY(-8px) scale(0.98)' }}
                  animate={{ opacity: 1, transform: 'translateY(0px) scale(1)', transition: { duration: 0.18, ease: [0.23, 1, 0.32, 1] } }}
                  exit={still ? { opacity: 0 } : { opacity: 0, transform: 'translateY(-6px) scale(0.98)', transition: { duration: 0.14 } }}
                  className="min-h-16 flex-1 overflow-y-auto rounded-2xl border border-border/70 bg-surface/90 p-3 text-xs shadow-lg backdrop-blur-xl"
                >
                  <div className="flex flex-col gap-2.5">
                    <div>
                      <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">Companion brain</div>
                      <div className="flex flex-wrap gap-1">
                        {VOICE_THINKING_LEVELS.map((level) => (
                          <button
                            key={level}
                            type="button"
                            onClick={(event) => {
                              if (!event.nativeEvent.isTrusted) return
                              setThinking(level)
                              if (phase !== 'error' && phase !== 'idle') void retry()
                            }}
                            className={cn(
                              'rounded-full border px-2.5 py-0.5 text-[11px] capitalize transition-colors',
                              thinking === level
                                ? 'border-emerald-400/50 bg-emerald-400/15 text-foreground'
                                : 'border-border/50 bg-background/40 text-muted-foreground hover:text-foreground',
                            )}
                          >
                            {level}
                          </button>
                        ))}
                      </div>
                    </div>
                    <div>
                      <div className="mb-1.5 text-[11px] font-medium text-muted-foreground">
                        Voice <span className="opacity-70">· {voicePresetOf(voice).tagline}</span>
                      </div>
                      <div className="flex flex-wrap gap-1">
                        {VOICE_NAMES.map((candidate) => {
                          const preset = VOICE_PRESETS[candidate]
                          return (
                            <button
                              key={candidate}
                              type="button"
                              title={preset.tagline}
                              data-voice-preset={candidate}
                              onClick={(event) => {
                                if (!event.nativeEvent.isTrusted) return
                                setVoice(candidate)
                                if (phase !== 'error' && phase !== 'idle') void retry()
                              }}
                              className={cn(
                                'rounded-full border px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                                voice === candidate
                                  ? 'border-emerald-400/50 bg-emerald-400/15 text-foreground'
                                  : 'border-border/50 bg-background/40 text-muted-foreground hover:text-foreground',
                              )}
                            >
                              {preset.label}
                            </button>
                          )
                        })}
                      </div>
                    </div>
                    <div>
                      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-1">
                        <label htmlFor="hobkin-voice-personality" className="text-[11px] font-medium text-muted-foreground">
                          Personality <span className="opacity-65">(optional)</span>
                        </label>
                        <div className="flex flex-wrap gap-1">
                          {VOICE_PERSONALITY_STARTERS.map((starter) => (
                            <button
                              key={starter.id}
                              type="button"
                              onClick={() => setPersonalityDraft(starter.prompt)}
                              className="rounded-full border border-border/50 bg-background/40 px-2 py-0.5 text-[10px] font-medium text-muted-foreground hover:text-foreground"
                            >
                              {starter.label}
                            </button>
                          ))}
                        </div>
                      </div>
                      <textarea
                        id="hobkin-voice-personality"
                        rows={2}
                        maxLength={VOICE_PERSONALITY_MAX_CHARS}
                        value={personalityDraft}
                        onChange={(event) => setPersonalityDraft(event.target.value)}
                        placeholder="e.g. Humor setting 75%, dry deadpan banter, blunt honesty…"
                        className="w-full resize-y rounded-lg border border-border/70 bg-background/60 px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-emerald-400/60 focus:outline-none"
                      />
                      <div className="mt-1.5 flex items-center justify-end gap-1.5">
                        {personalityDraft.trim() || personality ? (
                          <button
                            type="button"
                            onClick={(event) => {
                              if (!event.nativeEvent.isTrusted) return
                              setPersonalityDraft('')
                              setPersonality('')
                              setSettingsOpen(false)
                              if (phase !== 'error' && phase !== 'idle') void retry()
                            }}
                            className="rounded-lg border border-border/60 bg-background/40 px-2 py-1 text-[11px] font-medium text-muted-foreground hover:text-foreground"
                          >
                            Clear
                          </button>
                        ) : null}
                        <button
                          type="button"
                          disabled={personalityDraft.trim() === personality}
                          onClick={(event) => {
                            if (!event.nativeEvent.isTrusted) return
                            setPersonality(personalityDraft)
                            setSettingsOpen(false)
                            if (phase !== 'error' && phase !== 'idle') void retry()
                          }}
                          className="rounded-lg border border-emerald-400/45 bg-emerald-400/15 px-2.5 py-1 text-[11px] font-medium text-foreground hover:bg-emerald-400/25 disabled:opacity-45"
                        >
                          {phase === 'idle' ? 'Apply' : 'Apply & reconnect'}
                        </button>
                      </div>
                    </div>
                    <div>
                      <label htmlFor="hobkin-voice-op-ref" className="mb-1 block text-[11px] font-medium text-muted-foreground">
                        1Password item or <code className="text-[10px]">op://</code> ref <span className="opacity-65">(optional — blank uses ~/.zshrc)</span>
                      </label>
                      <div className="flex gap-1.5">
                        <input
                          id="hobkin-voice-op-ref"
                          type="text"
                          value={opRef}
                          onChange={(event) => setOpRef(event.target.value)}
                          placeholder="e.g. Gemini API or op://Private/Gemini API/credential"
                          className="min-w-0 flex-1 rounded-lg border border-border/70 bg-background/60 px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-emerald-400/60 focus:outline-none"
                        />
                        <button
                          type="button"
                          onClick={(event) => {
                            if (!event.nativeEvent.isTrusted) return
                            setSettingsOpen(false)
                            if (phase !== 'idle') void retry()
                          }}
                          className="rounded-lg border border-border/70 bg-surface-2 px-2.5 py-1.5 text-[11px] font-medium text-foreground hover:bg-surface"
                        >
                          {phase === 'idle' ? 'Done' : 'Reconnect'}
                        </button>
                      </div>
                    </div>
                  </div>
                </motion.div>
              ) : null}
            </AnimatePresence>

            {/* Centerpiece: Refractive WebGL2 Orb + live status + tool pills */}
            <div className={cn('flex min-h-16 flex-1 flex-col items-center justify-center-safe overflow-y-auto', settingsOpen && phase !== 'error' && 'hidden')} style={{ gap }}>
              {!settingsOpen && phase !== 'error' && (
                <motion.div
                  className="relative grid min-h-9 w-full flex-1 place-items-center [container-type:size]"
                  variants={stillVariants(
                    {
                      away: { opacity: 0, transform: 'translateY(-22px) scale(0.92)', transition: sheetLeave },
                      here: { opacity: 1, transform: 'translateY(0px) scale(1)', transition: orbArrive },
                    },
                    still,
                  )}
                >
                  <VoiceOrb
                    phase={phase}
                    sampleLevels={sampleVoiceAudioLevels}
                    onClick={handleOrbClick}
                    disabled={phase === 'idle' && !canStart}
                    size={orbSize}
                    className="cursor-pointer rounded-full focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-400/70"
                  />
                </motion.div>
              )}

              {/* Live agent control activity chips */}
              {phase !== 'error' && tools.length > 0 ? (
                <div className={cn('flex max-w-full shrink-0 items-center justify-center-safe gap-1.5 px-2', size.height < 380 ? 'overflow-x-auto' : 'flex-wrap')}>
                  {tools.map((tool) => (
                    <span
                      key={tool.id}
                      className={cn(
                        'inline-flex max-w-[260px] shrink-0 items-center gap-1.5 truncate rounded-full border px-2.5 py-0.5 text-[11px] backdrop-blur-md',
                        tool.status === 'running' && 'border-indigo-400/40 bg-indigo-500/15 text-indigo-200',
                        tool.status === 'done' && 'border-emerald-400/35 bg-emerald-500/12 text-emerald-200',
                        tool.status === 'error' && 'border-rose-400/40 bg-rose-500/15 text-rose-200',
                      )}
                    >
                      {tool.status === 'running' ? (
                        <Loader2 className="size-3 shrink-0 animate-spin" aria-hidden="true" />
                      ) : tool.status === 'done' ? (
                        <Check className="size-3 shrink-0" aria-hidden="true" />
                      ) : (
                        <X className="size-3 shrink-0" aria-hidden="true" />
                      )}
                      <span className="truncate">{tool.summary}</span>
                    </span>
                  ))}
                </div>
              ) : null}

              {/* Error & inline credential recovery */}
              {phase === 'error' && error ? (
                <div className="w-full max-w-[340px] shrink-0 rounded-2xl border border-rose-400/35 bg-surface/85 p-3 text-left text-[12px] text-foreground shadow-lg backdrop-blur-xl">
                  <p role="alert" className="break-words leading-snug text-bad-fg">{error}</p>
                  {errorCode === 'missing_key' ? (
                    <div className="mt-2.5 flex flex-col gap-2">
                      <input
                        type="text"
                        value={opRef}
                        onChange={(event) => setOpRef(event.target.value)}
                        placeholder="1Password item or op://… (or use ~/.zshrc)"
                        className="w-full rounded-lg border border-border/70 bg-background/70 px-2.5 py-1.5 text-[12px] text-foreground placeholder:text-muted-foreground/60 focus:border-emerald-400/60 focus:outline-none"
                      />
                    </div>
                  ) : null}
                  {errorCode === 'missing_key' || errorCode === 'disabled' ? (
                    <button
                      type="button"
                      onClick={() => {
                        end()
                        useSettingsNav.getState().requestJump('Voice mode')
                        const view = useView.getState()
                        if (view.screen !== 'settings') view.toggleSettings()
                      }}
                      className="mt-2.5 rounded-full border border-border/70 bg-surface-2 px-3 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-surface"
                    >
                      Open Settings
                    </button>
                  ) : null}
                </div>
              ) : null}

              {/* Airy fading live transcript */}
              {transcript.length > 0 && phase !== 'error' ? (
                <div
                  ref={transcriptRef}
                  style={{ maxHeight: transcriptHeight }}
                  className="w-full max-w-[360px] shrink-0 overflow-y-auto px-2 text-center text-[12px] leading-relaxed [mask-image:linear-gradient(to_bottom,transparent,black_24%,black)]"
                >
                  {transcript.slice(-4).map((line) => (
                    <p
                      key={line.id}
                      className={cn(
                        'py-0.5',
                        line.role === 'user' ? 'text-muted-foreground' : 'text-foreground/90',
                      )}
                    >
                      {line.text}
                    </p>
                  ))}
                </div>
              ) : null}
            </div>

            {/* Bottom floating frosted control dock */}
            <motion.div
              className="flex shrink-0 flex-col items-center"
              style={{ gap }}
              variants={stillVariants(
                {
                  away: { opacity: 0, transform: 'translateY(14px)', transition: sheetLeave },
                  here: { opacity: 1, transform: 'translateY(0px)', transition: dockArrive },
                },
                still,
              )}
            >
              <div className="flex items-center gap-2 rounded-full border border-border/65 bg-surface/75 px-2.5 py-1.5 shadow-lg backdrop-blur-xl">
                {phase === 'idle' ? (
                  <button type="button" data-voice-control="start" disabled={!canStart} onClick={(event) => { if (event.nativeEvent.isTrusted && canStart) void start() }} className="rounded-full bg-surface-2 px-3.5 py-1.5 text-[12px] disabled:opacity-45">Start voice</button>
                ) : phase === 'error' ? (
                  <button
                    type="button"
                    data-voice-control="retry"
                    onClick={(event) => { if (event.nativeEvent.isTrusted) void retry() }}
                    className="inline-flex items-center gap-1.5 rounded-full border border-emerald-400/45 bg-emerald-400/15 px-3 py-1 text-[11px] font-medium text-foreground transition-colors hover:bg-emerald-400/25"
                  >
                    <RefreshCw className="size-3" aria-hidden="true" />
                    Try again
                  </button>
                ) : <button
                  type="button"
                  data-voice-control={paused ? 'resume' : 'pause'}
                  onClick={(event) => { if (!paused || event.nativeEvent.isTrusted) togglePause() }}
                  disabled={!paused && phase === 'connecting'}
                  aria-label={paused ? 'Resume microphone' : 'Pause microphone'}
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-[12px] font-medium transition-[background-color,color,transform] duration-150 ease-out active:scale-[0.97] disabled:opacity-45',
                    paused
                      ? 'bg-amber-400/20 text-amber-200 hover:bg-amber-400/30'
                      : 'bg-surface-2/85 text-foreground hover:bg-surface-2',
                  )}
                >
                  {paused ? (
                    <>
                      <Play className="size-3.5" aria-hidden="true" />
                      Resume
                    </>
                  ) : (
                    <>
                      <Pause className="size-3.5" aria-hidden="true" />
                      Pause
                    </>
                  )}
                </button>}

                {phase === 'speaking' || phase === 'thinking' ? (
                  <button
                    type="button"
                    data-voice-control={phase === 'thinking' ? 'cancel' : 'interrupt'}
                    onClick={phase === 'thinking' ? cancel : interrupt}
                    aria-label={phase === 'thinking' ? 'Cancel current command' : 'Interrupt speaking'}
                    className="inline-flex items-center gap-1.5 rounded-full bg-surface-2/85 px-3 py-1.5 text-[12px] font-medium text-foreground transition-[background-color,transform] duration-150 ease-out hover:bg-surface-2 active:scale-[0.97]"
                  >
                    <VolumeX className="size-3.5" aria-hidden="true" />
                    {phase === 'thinking' ? 'Cancel' : 'Interrupt'}
                  </button>
                ) : null}

                <button
                  type="button"
                  data-voice-control="end"
                  onClick={end}
                  aria-label="End voice mode"
                  className="inline-flex items-center gap-1.5 rounded-full bg-rose-500/18 px-3.5 py-1.5 text-[12px] font-medium text-rose-200 transition-[background-color,transform] duration-150 ease-out hover:bg-rose-500/28 active:scale-[0.97]"
                >
                  <Square className="size-3 fill-current" aria-hidden="true" />
                  End
                </button>
              </div>

              <div className={cn('flex items-center gap-3 text-[11px] text-muted-foreground/75', size.height < 380 && 'hidden')}>
                <span className="inline-flex items-center gap-1">
                  {paused || micMuted ? <MicOff className="size-3" aria-hidden="true" /> : <Mic className="size-3" aria-hidden="true" />}
                  {phase === 'idle' ? 'Microphone off' : <><Kbd>Space</Kbd> {paused ? 'resume' : 'pause'}</>}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Kbd>⌃⌘E</Kbd> end
                </span>
              </div>
            </motion.div>
          </motion.div>
        </motion.div>
      ) : null}
    </AnimatePresence>
  )
  return mount ? createPortal(sheet, mount) : sheet
}
