import { RotateCcw } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { useHost } from '@/lib/host/hooks.ts'
import { cn } from '@/lib/utils.ts'
import { readSettings, updateSettings } from '../client.ts'
import {
  ACTIVISM_OPTIONS,
  COUNTER_PROPOSAL_OPTIONS,
  DEBATE_PRESET_OPTIONS,
  DEFAULT_DEBATE_CONFIG,
  MAX_DISCUSSION_ROUNDS,
  MAX_REVISIONS,
  MAX_STEERING_NOTE_CHARS,
  MIN_DISCUSSION_ROUNDS,
  MIN_REVISIONS,
  POSTURE_OPTIONS,
  RUBBER_STAMP_OPTIONS,
  VOTING_THRESHOLD_OPTIONS,
  detectPreset,
  type DebateConfig,
  type DebatePosture,
  type UpdateSettingsArgs,
} from '../debate-config.ts'
import { displayError } from './model.ts'

const ROUND_VALUES = Array.from({ length: MAX_DISCUSSION_ROUNDS - MIN_DISCUSSION_ROUNDS + 1 }, (_, i) => String(MIN_DISCUSSION_ROUNDS + i))
const REVISION_VALUES = Array.from({ length: MAX_REVISIONS - MIN_REVISIONS + 1 }, (_, i) => String(MIN_REVISIONS + i))

function Segmented<Value extends string>({
  label,
  value,
  options,
  disabled,
  onChoose,
}: {
  label: string
  value: Value
  options: readonly { value: Value; label: string }[]
  disabled: boolean
  onChoose: (value: Value) => void
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      className="flex flex-wrap gap-0.5 rounded-full bg-tone-1 p-0.5"
      onKeyDown={(event) => {
        if (disabled) return
        const delta = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0
        if (!delta) return
        const next = options[(options.findIndex((option) => option.value === value) + delta + options.length) % options.length]!
        const button = event.currentTarget.querySelector<HTMLElement>(`[data-value="${next.value}"]`)
        button?.focus()
        onChoose(next.value)
        event.preventDefault()
      }}
    >
      {options.map((option) => {
        const selected = option.value === value
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            data-value={option.value}
            data-stop={selected ? '' : undefined}
            tabIndex={selected ? 0 : -1}
            disabled={disabled}
            onClick={() => onChoose(option.value)}
            className={cn(
              'h-7 rounded-full px-3 text-[12px] font-medium whitespace-nowrap transition-colors',
              selected ? 'bg-surface-2 text-foreground' : 'text-muted-foreground hover:text-foreground',
              disabled && 'opacity-50',
            )}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

function SettingRow({
  title,
  description,
  children,
}: {
  title: string
  description: string
  children: React.ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-[12rem] flex-1">
        <span className="block text-[13px] font-medium">{title}</span>
        <span className="block text-[12px] leading-snug text-muted-foreground">{description}</span>
      </div>
      {children}
    </div>
  )
}

export interface ConferenceSettingsViewProps {
  load?: () => Promise<DebateConfig>
  save?: (args: UpdateSettingsArgs) => Promise<DebateConfig>
  connected?: boolean
}

export function ConferenceSettingsPanel({
  load = readSettings,
  save = updateSettings,
  connected: forcedConnected,
}: ConferenceSettingsViewProps) {
  const link = useHost((state) => state.link)
  const home = useHost((state) => state.home)
  const connected = forcedConnected ?? link === 'open'

  const [config, setConfig] = useState<DebateConfig>({ ...DEFAULT_DEBATE_CONFIG })
  const [loaded, setLoaded] = useState(false)
  const [saving, setSaving] = useState(false)
  const [noteDraft, setNoteDraft] = useState('')
  const [error, setError] = useState<string>()
  const [notice, setNotice] = useState<string>()
  const seq = useRef(0)

  useEffect(() => {
    if (!connected) return
    let active = true
    setError(undefined)
    void load().then(
      (next) => {
        if (!active) return
        setConfig(next)
        setNoteDraft(next.steeringNote)
        setLoaded(true)
      },
      (cause) => {
        if (!active) return
        setError(displayError(cause))
        setLoaded(true)
      },
    )
    return () => { active = false }
  }, [connected, home, load])

  async function apply(args: UpdateSettingsArgs, feedback: string) {
    if (!connected) return
    const run = ++seq.current
    setSaving(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const next = await save(args)
      if (seq.current !== run) return
      setConfig(next)
      setNoteDraft(next.steeringNote)
      setNotice(feedback)
    } catch (cause) {
      if (seq.current !== run) return
      setError(displayError(cause))
    } finally {
      if (seq.current === run) setSaving(false)
    }
  }

  const preset = detectPreset(config)
  const activePresetInfo = DEBATE_PRESET_OPTIONS.find((item) => item.value === (preset === 'custom' ? config.posture : preset))
  const disabled = !connected || saving || !loaded
  const noteDirty = noteDraft.trim() !== config.steeringNote

  return (
    <div className="flex flex-col gap-3 border-t border-border/60 pt-3" data-conference-settings="">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-[14px] font-semibold">Debate defaults</h3>
          <p className="text-[12px] text-muted-foreground">
            Controls how hard agents push back, hold their ground, and concede in new conferences. You can still override per room.
          </p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          disabled={disabled}
          data-stop=""
          onClick={() => void apply({ reset: true }, 'Restored Strong opinions defaults.')}
        >
          <RotateCcw className="mr-1.5 size-3.5" aria-hidden="true" />
          Reset defaults
        </Button>
      </div>

      <div className="flex flex-col gap-2 rounded-2xl bg-surface p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-[13px] font-semibold">Preset</span>
            {preset === 'custom' && (
              <span className="rounded-full bg-tone-1 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">Custom</span>
            )}
          </div>
          <Segmented
            label="Conference debate preset"
            value={preset === 'custom' ? config.posture : preset}
            options={DEBATE_PRESET_OPTIONS.map(({ value, label }) => ({ value, label }))}
            disabled={disabled}
            onChoose={(next: DebatePosture) => void apply({ preset: next }, `Preset set to ${DEBATE_PRESET_OPTIONS.find(p => p.value === next)?.label ?? next}.`)}
          />
        </div>
        {activePresetInfo && <p className="text-[12px] text-muted-foreground">{activePresetInfo.summary}</p>}
      </div>

      <div className="grid grid-cols-2 gap-3 @max-[760px]:grid-cols-1">
        <div className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
          <h4 className="text-[12.5px] font-semibold text-muted-foreground">Discussion depth</h4>
          <SettingRow
            title="Agent posture"
            description="How firmly agents argue across lanes and defend before folding."
          >
            <Segmented
              label="Agent posture"
              value={config.posture}
              options={POSTURE_OPTIONS}
              disabled={disabled}
              onChoose={(posture) => void apply({ debate: { posture } }, 'Saved posture.')}
            />
          </SettingRow>
          <SettingRow
            title="Floor rounds per topic"
            description="Peer-to-peer and rebuttal rounds after pass 1 (0 = blind challenge only)."
          >
            <Segmented
              label="Floor rounds per topic"
              value={String(config.discussionRounds)}
              options={ROUND_VALUES.map((value) => ({ value, label: value }))}
              disabled={disabled}
              onChoose={(value) => void apply({ debate: { discussionRounds: Number(value) } }, `Floor rounds set to ${value}.`)}
            />
          </SettingRow>
          <SettingRow
            title="Author revisions"
            description="Maximum wording rewrites before locking for the ballot."
          >
            <Segmented
              label="Author revisions"
              value={String(config.maxRevisions)}
              options={REVISION_VALUES.map((value) => ({ value, label: value }))}
              disabled={disabled}
              onChoose={(value) => void apply({ debate: { maxRevisions: Number(value) } }, `Max revisions set to ${value}.`)}
            />
          </SettingRow>
        </div>

        <div className="flex flex-col gap-3 rounded-2xl bg-surface p-4">
          <h4 className="text-[12.5px] font-semibold text-muted-foreground">Facilitation &amp; decision rules</h4>
          <SettingRow
            title="Counter-proposals"
            description={COUNTER_PROPOSAL_OPTIONS.find((item) => item.value === config.counterProposals)?.summary ?? ''}
          >
            <Segmented
              label="Counter-proposals"
              value={config.counterProposals}
              options={COUNTER_PROPOSAL_OPTIONS.map(({ value, label }) => ({ value, label }))}
              disabled={disabled}
              onChoose={(counterProposals) => void apply({ debate: { counterProposals } }, 'Saved counter-proposal rule.')}
            />
          </SettingRow>
          <SettingRow
            title="Anti-rubber-stamp check"
            description={RUBBER_STAMP_OPTIONS.find((item) => item.value === config.rubberStampCheck)?.summary ?? ''}
          >
            <Segmented
              label="Anti-rubber-stamp check"
              value={config.rubberStampCheck}
              options={RUBBER_STAMP_OPTIONS.map(({ value, label }) => ({ value, label }))}
              disabled={disabled}
              onChoose={(rubberStampCheck) => void apply({ debate: { rubberStampCheck } }, 'Saved anti-rubber-stamp check.')}
            />
          </SettingRow>
          <SettingRow
            title="Facilitator activism"
            description={ACTIVISM_OPTIONS.find((item) => item.value === config.facilitatorActivism)?.summary ?? ''}
          >
            <Segmented
              label="Facilitator activism"
              value={config.facilitatorActivism}
              options={ACTIVISM_OPTIONS.map(({ value, label }) => ({ value, label }))}
              disabled={disabled}
              onChoose={(facilitatorActivism) => void apply({ debate: { facilitatorActivism } }, 'Saved Facilitator activism.')}
            />
          </SettingRow>
          <SettingRow
            title="Voting rule"
            description={VOTING_THRESHOLD_OPTIONS.find((item) => item.value === config.votingThreshold)?.summary ?? ''}
          >
            <Segmented
              label="Voting rule"
              value={config.votingThreshold}
              options={VOTING_THRESHOLD_OPTIONS.map(({ value, label }) => ({ value, label }))}
              disabled={disabled}
              onChoose={(votingThreshold) => void apply({ debate: { votingThreshold } }, 'Saved voting rule.')}
            />
          </SettingRow>
        </div>
      </div>

      <div className="flex flex-col gap-2 rounded-2xl bg-surface p-4">
        <div className="flex items-center justify-between gap-2">
          <label htmlFor="cr-default-steering-note" className="text-[13px] font-medium">
            Standing steering note (optional)
          </label>
          <span className="text-[11px] text-muted-foreground tabular-nums">
            {noteDraft.length}/{MAX_STEERING_NOTE_CHARS}
          </span>
        </div>
        <p className="text-[12px] text-muted-foreground">
          Added to every new conference alongside the room’s goal — e.g. priorities, tie-breakers, or tradeoffs to watch.
        </p>
        <div className="flex flex-wrap items-end gap-2">
          <textarea
            id="cr-default-steering-note"
            rows={2}
            maxLength={MAX_STEERING_NOTE_CHARS}
            data-stop=""
            disabled={disabled}
            value={noteDraft}
            placeholder="e.g. Challenge scope creep; prefer reversible shipping choices over broad consensus."
            onChange={(event) => setNoteDraft(event.currentTarget.value)}
            className="min-w-[16rem] flex-1 resize-y rounded-xl border border-border-strong bg-tone-1 px-3 py-2 text-[13px]"
          />
          <Button
            type="button"
            size="sm"
            variant="outline"
            data-stop=""
            disabled={disabled || !noteDirty}
            onClick={() => void apply({ debate: { steeringNote: noteDraft.trim() } }, 'Saved steering note.')}
          >
            Save note
          </Button>
        </div>
      </div>

      {error ? (
        <p role="alert" className="text-[12px] text-destructive">{error}</p>
      ) : notice ? (
        <p role="status" className="text-[12px] text-muted-foreground">{notice}</p>
      ) : null}
    </div>
  )
}
