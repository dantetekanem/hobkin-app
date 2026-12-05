import {
  ANTIGRAVITY_AGENT_KINDS,
  type AntigravityAgentKind,
  type AntigravityEffort,
  type AntigravityModelOption,
  type AntigravityPermission,
} from '#shared/protocol/antigravity.ts'
import { normalizeAntigravityModel } from '#shared/tiers/antigravity.ts'
import { Switch } from '@/components/ui/switch.tsx'
import { useHasHost } from '@/lib/host/index.ts'
import { saveAntigravity, useAntigravity, useReadAntigravity } from './antigravity-store.ts'
import { Choice, Tile } from './SettingsScreen.tsx'
import { antigravityValue } from './subscriptions.ts'

const KINDS: Record<AntigravityAgentKind, string> = { work: 'Work', sessions: 'Delegated jobs', routines: 'Routines' }

const ALL_EFFORTS: readonly { value: AntigravityEffort; label: string }[] = [
  { value: 'tier', label: 'Follow the tier' },
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'xhigh', label: 'Extra high' },
  { value: 'max', label: 'Max' },
]

const PERMISSIONS: readonly { value: AntigravityPermission; label: string; says: string }[] = [
  { value: 'auto', label: 'Auto', says: 'Workspace edits and safe commands proceed; risky actions ask you.' },
  { value: 'ask', label: 'Ask me', says: 'Every action that needs approval asks you.' },
  { value: 'edits', label: 'Edits', says: 'Workspace edits go ahead, commands ask.' },
  { value: 'all', label: 'Everything', says: 'No approval, as Pi’s agents work today.' },
]

function modelOptions(models: readonly AntigravityModelOption[], current: string): { value: string; label: string }[] {
  const list = [{ value: 'default', label: 'Account default' }]
  const seen = new Set<string>(['default'])
  for (const model of models) {
    if (!model.id || seen.has(model.id)) continue
    seen.add(model.id)
    list.push({ value: model.id, label: model.name || model.id })
  }
  if (current && !seen.has(current)) list.push({ value: current, label: current })
  return list
}

function effortOptions(models: readonly AntigravityModelOption[], currentModel: string): { options: { value: AntigravityEffort; label: string }[]; managed: boolean } {
  if (currentModel === 'default') return { options: [...ALL_EFFORTS], managed: false }
  const found = models.find((m) => m.id === currentModel)
  if (!found) return { options: [...ALL_EFFORTS], managed: false }
  if (found.efforts.length === 0) return { options: [ALL_EFFORTS[0]!], managed: true }
  const allowed = new Set<string>(found.efforts)
  return {
    options: ALL_EFFORTS.filter((item) => item.value === 'tier' || allowed.has(item.value)),
    managed: false,
  }
}

/**
 * Which of hobkin's other agents run on Antigravity CLI instead of Pi, and how (092-antigravity-cli).
 * A change is saved at once through the host and the tile shows what the host answers. The main chat stays on Pi.
 */
export function AntigravityTile() {
  const hasHost = useHasHost()
  const agy = useReadAntigravity()
  const problem = useAntigravity((store) => store.saveProblem)
  const readProblem = useAntigravity((store) => store.readProblem)
  const apply = saveAntigravity

  const settings = agy?.settings
  const missing = agy !== null && !agy.status.installed
  const className = 'col-span-6 @max-[820px]:col-span-2'

  if (!settings || missing) {
    return (
      <Tile name="Antigravity" value={settings ? antigravityValue(settings) : 'Agents run on Pi'} className={className}>
        <p className="text-[13px] text-muted-foreground">{whyNoChoices(hasHost, missing, readProblem)}</p>
      </Tile>
    )
  }

  const liveModels = agy.status.models ?? []
  const modelValue = normalizeAntigravityModel(settings.model, liveModels)
  const models = modelOptions(liveModels, modelValue)
  const efforts = effortOptions(liveModels, modelValue)
  const effortValue = efforts.options.some((item) => item.value === settings.effort) ? settings.effort : 'tier'

  return (
    <Tile name="Antigravity" value={antigravityValue(settings)} className={className}>
      <label className="flex items-start gap-3">
        <Switch
          checked={settings.enabled}
          onCheckedChange={(enabled) => void apply({ enabled })}
          data-stop=""
          className="mt-0.5"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-[14px] font-medium">Run agents on Antigravity</span>
          <span className="block text-[12px] leading-snug text-muted-foreground">Work, delegated jobs and routines. The chat stays on Pi.</span>
        </span>
      </label>
      {settings.enabled ? (
        <div className="flex flex-col gap-3">
          <div role="group" aria-label="Agents on Antigravity" className="flex flex-wrap gap-x-6 gap-y-2">
            {ANTIGRAVITY_AGENT_KINDS.map((kind) => (
              <label key={kind} className="flex items-center gap-2 text-[13px]">
                <Switch
                  checked={settings.kinds[kind]}
                  onCheckedChange={(on) => void apply({ kinds: { [kind]: on } })}
                  data-stop=""
                />
                {KINDS[kind]}
              </label>
            ))}
          </div>
          <Setting label="Model">
            <Choice
              label="Model"
              value={modelValue}
              options={models}
              onChoose={(model) => {
                const nextEfforts = effortOptions(liveModels, model)
                const keepEffort =
                  settings.effort === 'tier' || (!nextEfforts.managed && nextEfforts.options.some((item) => item.value === settings.effort))
                void apply({ model, ...(keepEffort ? {} : { effort: 'tier' }) })
              }}
            />
          </Setting>
          <Setting label="Effort">
            {efforts.managed ? (
              <p className="text-[12px] text-muted-foreground">This model manages thinking effort automatically.</p>
            ) : (
              <Choice label="Effort" value={effortValue} options={efforts.options} onChoose={(effort) => void apply({ effort })} />
            )}
          </Setting>
          <Setting label="Permissions">
            <Choice label="Permissions" value={settings.permissions} options={PERMISSIONS} onChoose={(permissions) => void apply({ permissions })} />
            <p className="text-[12px] text-muted-foreground">{PERMISSIONS.find((choice) => choice.value === settings.permissions)!.says}</p>
          </Setting>
          <label className="flex items-center gap-2.5 text-[13px]">
            <Switch
              checked={settings.sandbox}
              onCheckedChange={(sandbox) => void apply({ sandbox })}
              data-stop=""
            />
            <span>Run shell commands in OS sandbox</span>
          </label>
        </div>
      ) : null}
      <p className="text-[12px] text-muted-foreground">
        Agents on Antigravity use your Google AI account{agy.status.plan ? ` (${agy.status.plan})` : ''}.
      </p>
      {problem ? (
        <p role="alert" className="text-[12px] text-destructive">
          Not saved. {problem}
        </p>
      ) : null}
    </Tile>
  )
}

function Setting({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      <h3 className="text-[13px] font-medium">{label}</h3>
      {children}
    </div>
  )
}

/** What the tile says while it has no choices to offer. */
function whyNoChoices(hasHost: boolean, missing: boolean, readProblem: string | null): string {
  if (!hasHost) return 'Connect to hobkin to run its agents on Antigravity.'
  if (missing) return 'Antigravity CLI is not installed on this Mac. Get it in Subscriptions.'
  if (readProblem) return `Could not look for Antigravity. ${readProblem}`
  return 'Looking for Antigravity…'
}
