import { AudioLines, ExternalLink, KeyRound, Monitor, Sparkles, Trash2 } from 'lucide-react'
import { useEffect, useState } from 'react'
import { DICTATION_CAPTURE_FPS, DICTATION_CLEANUP_MINUTES } from '#shared/protocol/ui-settings.ts'
import { useSettings } from './store.ts'
import {
  VOICE_NAMES,
  VOICE_PERSONALITY_MAX_CHARS,
  VOICE_PERSONALITY_STARTERS,
  VOICE_PRESETS,
  VOICE_THINKING_LEVELS,
  voicePresetOf,
  type VoiceKeySource,
  type VoiceName,
  type VoiceThinkingLevel,
} from '#shared/protocol/voice.ts'
import { Rise } from '@/app/Reveal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { runCommand, useHasHost } from '@/lib/host/index.ts'
import { useVoice } from '@/features/voice/store.ts'
import { cn } from '@/lib/utils.ts'
import { RemoteVoiceSection } from './RemoteVoiceSection.tsx'

const AI_STUDIO_KEY_URL = 'https://aistudio.google.com/apikey'

const THINKING_LABELS: Record<VoiceThinkingLevel, string> = {
  low: 'Low',
  medium: 'Medium',
  high: 'High',
}

function sourceNote(source: VoiceKeySource | null, keyHint: string | null): string {
  switch (source) {
    case 'proxy':
      return 'Using the configured local proxy.'
    case 'settings':
      return keyHint ? `Using key saved in Hobkin settings (${keyHint}).` : 'Using key saved in Hobkin settings.'
    case 'zshrc':
      return 'Using GEMINI_API_KEY from ~/.zshrc.'
    case 'env':
      return 'Using GEMINI_API_KEY from the launch environment.'
    case '1password':
      return 'Using 1Password reference via Touch ID.'
    default:
      return 'No Gemini API key configured yet.'
  }
}

/**
 * Full-width Settings card for Voice Mode arranged as a balanced 2x2 grid:
 * Gemini API key, 1Password reference, Thinking depth, and Voice selection.
 */
export function VoiceTile() {
  const hasHost = useHasHost()
  const enabled = useVoice((s) => s.enabled)
  const saveTranscripts = useVoice((s) => s.saveTranscripts)
  const voice = useVoice((s) => s.voice)
  const thinking = useVoice((s) => s.thinking)
  const personality = useVoice((s) => s.personality)
  const hasStoredKey = useVoice((s) => s.hasStoredKey)
  const keyHint = useVoice((s) => s.keyHint)
  const detectedSource = useVoice((s) => s.detectedSource)
  const opRef = useVoice((s) => s.opRef)
  const loadConfig = useVoice((s) => s.loadConfig)
  const saveConfig = useVoice((s) => s.saveConfig)
  const dictationScreenCapture = useSettings((s) => s.dictationScreenCapture)
  const setDictationScreenCapture = useSettings((s) => s.setDictationScreenCapture)

  const [keyDraft, setKeyDraft] = useState('')
  const [opDraft, setOpDraft] = useState(opRef)
  const [personalityDraft, setPersonalityDraft] = useState(personality)
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  useEffect(() => {
    if (hasHost) void loadConfig()
  }, [hasHost, loadConfig])

  useEffect(() => {
    setOpDraft(opRef)
  }, [opRef])

  useEffect(() => {
    setPersonalityDraft(personality)
  }, [personality])

  const commit = async (patch: Parameters<typeof saveConfig>[0], message?: string) => {
    setSaving(true)
    setNote(null)
    try {
      await saveConfig(patch)
      if (message) setNote(message)
    } catch (error) {
      setNote(error instanceof Error ? error.message : String(error))
    } finally {
      setSaving(false)
    }
  }

  const handleSaveKey = async () => {
    const trimmed = keyDraft.trim()
    if (!trimmed) return
    await commit({ apiKey: trimmed, enabled: true }, 'Saved Gemini API key.')
    setKeyDraft('')
  }

  const handleClearKey = async () => {
    await commit({ apiKey: null }, 'Cleared saved Gemini API key.')
  }

  const handleSaveOpRef = async () => {
    await commit({ opRef: opDraft.trim() }, opDraft.trim() ? 'Saved 1Password reference.' : 'Cleared 1Password reference.')
  }

  const handleSavePersonality = async () => {
    const trimmed = personalityDraft.trim()
    await commit({ personality: trimmed }, trimmed ? 'Saved voice personality.' : 'Cleared custom voice personality.')
  }

  const handleClearPersonality = async () => {
    setPersonalityDraft('')
    if (personality) {
      await commit({ personality: '' }, 'Cleared custom voice personality.')
    }
  }

  return (
    <Rise className="col-span-full">
      <section aria-label="Voice mode" tabIndex={-1} data-part="card" className="flex flex-col gap-4 rounded-3xl bg-background p-5">
        <header className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-col gap-1">
            <div className="flex items-center gap-2">
              <AudioLines className="size-4 text-muted-foreground" aria-hidden="true" />
              <h2 className="eyebrow">Voice mode</h2>
              <Kbd>⌃⌘E</Kbd>
            </div>
            <p className="text-[12.5px] text-muted-foreground">
              Press <Kbd>⌃⌘E</Kbd> to talk with Gemini Live. To dictate without sending, press <Kbd>⌃⌘V</Kbd> (or <Kbd>⇧⌃⌘V</Kbd> to capture mouse-tracked screenshots alongside your words).
              Dictation runs locally with Hex and Whisper Large v3 Turbo, even when Voice mode is off.
            </p>
          </div>
          <label className="flex items-center gap-2 text-[13px] font-medium">
            <span className="text-muted-foreground">{enabled ? 'On' : 'Off'}</span>
            <Switch
              data-stop=""
              aria-label="Enable Voice mode"
              data-voice-settings-field="enabled"
              checked={enabled}
              disabled={saving}
              onCheckedChange={(next) => void commit({ enabled: next })}
            />
          </label>
        </header>

        <div className="grid grid-cols-2 gap-3 @max-[720px]:grid-cols-1">
          {/* Cell 1: Gemini API key */}
          <div data-settings-subblock="voice-credentials" className="flex min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-surface p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <label htmlFor="hobkin-settings-gemini-key" className="flex items-center gap-1.5 text-[13px] font-medium">
                <KeyRound className="size-3.5 text-muted-foreground" aria-hidden="true" />
                Gemini API key
              </label>
              <button
                type="button"
                data-stop=""
                data-voice-settings-field="setup"
                onClick={() => void runCommand('system.open', { url: AI_STUDIO_KEY_URL }).catch(() => {})}
                className="inline-flex items-center gap-1 text-[11.5px] text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
              >
                Get a key in AI Studio
                <ExternalLink className="size-3" aria-hidden="true" />
              </button>
            </div>
            <div className="flex items-center gap-2">
              <input
                id="hobkin-settings-gemini-key"
                data-voice-settings-field="api-key"
                type="password"
                autoComplete="off"
                spellCheck={false}
                data-stop=""
                value={keyDraft}
                onChange={(event) => setKeyDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && keyDraft.trim()) {
                    event.preventDefault()
                    void handleSaveKey()
                  }
                }}
                placeholder={hasStoredKey ? `Saved (${detectedSource === 'proxy' ? '••••' : keyHint ?? '••••'}) — paste to replace` : 'Paste Gemini API key…'}
                className="h-9 min-w-0 flex-1 rounded-xl border border-input bg-background px-3 text-[12.5px] text-foreground placeholder:text-muted-foreground/70 outline-none focus-visible:border-ring"
              />
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-stop=""
                disabled={saving || !keyDraft.trim()}
                onClick={() => void handleSaveKey()}
              >
                Save
              </Button>
              {hasStoredKey ? (
                <Button
                  type="button"
                  size="icon-sm"
                  variant="ghost"
                  data-stop=""
                  aria-label="Clear saved Gemini API key"
                  disabled={saving}
                  onClick={() => void handleClearKey()}
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                </Button>
              ) : null}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              {sourceNote(detectedSource, keyHint)} {detectedSource !== 'proxy' && <>Stored owner-only in <code className="text-[11px]">~/.hobkin/voice.json</code>; also reads <code className="text-[11px]">GEMINI_API_KEY</code> from <code className="text-[11px]">~/.zshrc</code>.</>}
            </p>
          </div>

          {/* Cell 2: 1Password optional reference */}
          <div className="flex min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-surface p-4">
            <label htmlFor="hobkin-settings-voice-op" className="text-[13px] font-medium">
              1Password item or <code className="text-[11.5px]">op://</code> ref <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <div className="flex items-center gap-2">
              <input
                id="hobkin-settings-voice-op"
                data-voice-settings-field="op-ref"
                type="text"
                data-stop=""
                value={opDraft}
                onChange={(event) => setOpDraft(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') {
                    event.preventDefault()
                    void handleSaveOpRef()
                  }
                }}
                placeholder="e.g. Gemini API or op://Private/Gemini API/credential"
                className="h-9 min-w-0 flex-1 rounded-xl border border-input bg-background px-3 text-[12.5px] text-foreground placeholder:text-muted-foreground/65 outline-none focus-visible:border-ring"
              />
              <Button
                type="button"
                size="sm"
                variant="outline"
                data-stop=""
                disabled={saving || opDraft.trim() === opRef}
                onClick={() => void handleSaveOpRef()}
              >
                Save
              </Button>
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Unlock your key via Touch ID once per Hobkin run instead of storing it on disk. Leave blank to use the saved key or <code className="text-[11px]">~/.zshrc</code>.
            </p>
          </div>

          {/* Cell 3: Companion intelligence */}
          <div data-settings-subblock="voice-brain-persona" className="flex min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-surface p-4">
            <span className="text-[13px] font-medium">Companion brain</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Voice companion brain level">
              {VOICE_THINKING_LEVELS.map((level) => (
                <button
                  key={level}
                  type="button"
                  role="radio"
                  aria-checked={thinking === level}
                  data-stop=""
                  disabled={saving}
                  onClick={() => void commit({ thinking: level })}
                  className={cn(
                    'rounded-full border px-3 py-1 text-[12px] font-medium transition-colors',
                    thinking === level
                      ? 'border-foreground/30 bg-foreground text-background'
                      : 'border-border bg-background text-muted-foreground hover:text-foreground',
                  )}
                >
                  {THINKING_LABELS[level]}
                </button>
              ))}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              Low uses your fast tier; Medium picks fast or frontier automatically; High always uses your frontier tier for deeper reasoning.
            </p>
          </div>

          {/* Cell 4: Voice selection */}
          <div className="flex min-w-0 flex-col justify-between gap-2.5 rounded-2xl bg-surface p-4">
            <span className="text-[13px] font-medium">Voice</span>
            <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Voice persona">
              {VOICE_NAMES.map((candidate: VoiceName) => {
                const preset = VOICE_PRESETS[candidate]
                return (
                  <button
                    key={candidate}
                    type="button"
                    role="radio"
                    aria-checked={voice === candidate}
                    title={preset.tagline}
                    data-stop=""
                    disabled={saving}
                    onClick={() => void commit({ voice: candidate })}
                    className={cn(
                      'rounded-full border px-3 py-1 text-[12px] font-medium transition-colors',
                      voice === candidate
                        ? 'border-foreground/30 bg-foreground text-background'
                        : 'border-border bg-background text-muted-foreground hover:text-foreground',
                    )}
                  >
                    {preset.label}
                  </button>
                )
              })}
            </div>
            <p className="text-[11.5px] text-muted-foreground">
              {voicePresetOf(voice).label}: {voicePresetOf(voice).tagline}.
            </p>
          </div>
        </div>

        <RemoteVoiceSection />

        {/* Full-width Dictation screen capture settings */}
        <div data-settings-subblock="dictation-capture" className="flex min-w-0 flex-col gap-3 rounded-2xl bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <Monitor className="size-3.5 text-muted-foreground" aria-hidden="true" />
              <span className="text-[13px] font-medium">Dictation screen capture</span>
              <Kbd>⇧⌃⌘V</Kbd>
            </div>
            <span className="text-[11.5px] text-muted-foreground">1080p 16:9 WebP · temp folder only</span>
          </div>
          <div className="grid grid-cols-2 gap-3 @max-[720px]:grid-cols-1">
            <div className="flex min-w-0 flex-col gap-2">
              <span className="text-[12px] font-medium text-muted-foreground">Screenshot rate</span>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Dictation screenshot rate">
                {DICTATION_CAPTURE_FPS.choices.map((fps) => {
                  const label = fps === 0.5 ? 'Every 2s (0.5 fps)' : fps === 1 ? 'Every 1s (1 fps)' : '2× / sec (2 fps)'
                  return (
                    <button
                      key={fps}
                      type="button"
                      role="radio"
                      aria-checked={dictationScreenCapture.fps === fps}
                      data-stop=""
                      onClick={() => setDictationScreenCapture({ fps })}
                      className={cn(
                        'rounded-full border px-3 py-1 text-[12px] font-medium transition-colors',
                        dictationScreenCapture.fps === fps
                          ? 'border-foreground/30 bg-foreground text-background'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
            <div className="flex min-w-0 flex-col gap-2">
              <span className="text-[12px] font-medium text-muted-foreground">Auto-cleanup</span>
              <div className="flex flex-wrap gap-1.5" role="radiogroup" aria-label="Dictation capture auto-cleanup">
                {DICTATION_CLEANUP_MINUTES.choices.map((minutes) => {
                  const label = minutes < 60 ? `${minutes} min` : minutes === 60 ? '1 hour' : `${minutes / 60} hours`
                  return (
                    <button
                      key={minutes}
                      type="button"
                      role="radio"
                      aria-checked={dictationScreenCapture.cleanupMinutes === minutes}
                      data-stop=""
                      onClick={() => setDictationScreenCapture({ cleanupMinutes: minutes })}
                      className={cn(
                        'rounded-full border px-3 py-1 text-[12px] font-medium transition-colors',
                        dictationScreenCapture.cleanupMinutes === minutes
                          ? 'border-foreground/30 bg-foreground text-background'
                          : 'border-border bg-background text-muted-foreground hover:text-foreground',
                      )}
                    >
                      {label}
                    </button>
                  )
                })}
              </div>
            </div>
          </div>
          <p className="text-[11.5px] text-muted-foreground">
            Saves mouse-tracked screenshots and <code className="text-[11px]">metadata.txt</code> in macOS temp storage (excluded from backups) and deletes finished captures automatically after the retention window.
          </p>
        </div>

        {/* Full-width Session transcripts toggle */}
        <div data-settings-subblock="voice-transcripts" className="flex min-w-0 flex-wrap items-center justify-between gap-3 rounded-2xl bg-surface p-4">
          <div className="flex min-w-0 flex-col gap-0.5">
            <span className="text-[13px] font-medium">Save session transcripts</span>
            <p className="text-[11.5px] text-muted-foreground">
              Save redacted, owner-only logs in <code className="text-[11px]">~/.hobkin/voice-sessions/</code> (keeps latest 50, excluded from backups). Takes effect on the next voice session.
            </p>
          </div>
          <label className="flex shrink-0 items-center gap-2 text-[13px] font-medium">
            <span className="text-muted-foreground">{saveTranscripts ? 'On' : 'Off'}</span>
            <Switch
              data-stop=""
              aria-label="Save Voice mode session transcripts"
              data-voice-settings-field="save-transcripts"
              checked={saveTranscripts}
              disabled={saving}
              onCheckedChange={(next) =>
                void commit({ saveTranscripts: next }, next ? 'Session transcript saving enabled.' : 'Session transcript saving disabled.')
              }
            />
          </label>
        </div>

        {/* Full-width Personality row below the 2x2 grid */}
        <div className="flex min-w-0 flex-col gap-2.5 rounded-2xl bg-surface p-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <label htmlFor="hobkin-settings-voice-personality" className="flex items-center gap-1.5 text-[13px] font-medium">
              <Sparkles className="size-3.5 text-muted-foreground" aria-hidden="true" />
              Personality <span className="font-normal text-muted-foreground">(optional)</span>
            </label>
            <div className="flex flex-wrap items-center gap-1.5">
              {VOICE_PERSONALITY_STARTERS.map((starter) => (
                <button
                  key={starter.id}
                  type="button"
                  data-stop=""
                  disabled={saving}
                  onClick={() => setPersonalityDraft(starter.prompt)}
                  className="rounded-full border border-border bg-background px-2.5 py-0.5 text-[11px] font-medium text-muted-foreground transition-colors hover:border-foreground/30 hover:text-foreground"
                >
                  {starter.label}
                </button>
              ))}
            </div>
          </div>
          <textarea
            id="hobkin-settings-voice-personality"
            data-voice-settings-field="personality"
            rows={3}
            maxLength={VOICE_PERSONALITY_MAX_CHARS}
            data-stop=""
            value={personalityDraft}
            onChange={(event) => setPersonalityDraft(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter' && personalityDraft.trim() !== personality) {
                event.preventDefault()
                void handleSavePersonality()
              }
            }}
            placeholder="Describe tone, humor level, accent, or habits — e.g. Humor setting 75%, dry deadpan mission-control banter, blunt honesty, no corporate filler…"
            className="min-h-[74px] w-full resize-y rounded-xl border border-input bg-background px-3 py-2 text-[12.5px] leading-relaxed text-foreground placeholder:text-muted-foreground/65 outline-none focus-visible:border-ring"
          />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-[11.5px] text-muted-foreground">
              Shapes tone, humor, accent, and conversational style on top of {voicePresetOf(voice).label}. Takes effect on the next voice session.
            </p>
            <div className="flex items-center gap-2">
              <span className="text-[11px] tabular-nums text-muted-foreground/75">
                {personalityDraft.trim().length}/{VOICE_PERSONALITY_MAX_CHARS}
              </span>
              {personality || personalityDraft.trim() ? (
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  data-stop=""
                  disabled={saving}
                  onClick={() => void handleClearPersonality()}
                >
                  Clear
                </Button>
              ) : null}
              <Button
                type="button"
                size="sm"
                variant="secondary"
                data-stop=""
                disabled={saving || personalityDraft.trim() === personality}
                onClick={() => void handleSavePersonality()}
              >
                Save
              </Button>
            </div>
          </div>
        </div>

        {note ? (
          <p role="status" className="text-[12px] text-muted-foreground">
            {note}
          </p>
        ) : null}
      </section>
    </Rise>
  )
}
