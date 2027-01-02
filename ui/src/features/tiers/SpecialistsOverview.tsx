import { ChevronRight, Plus } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'
import type { SpecialistRole, SpecialistSettings } from '#shared/tiers/specialists.ts'
import type { ModelChoice, TierModel } from '#shared/tiers/tiers.ts'
import { Rise } from '@/app/Reveal.tsx'
import { Button } from '@/components/ui/button.tsx'
import { Switch } from '@/components/ui/switch.tsx'
import { otherModels } from './specialist-picker.ts'
import { modelWords } from './tier-models.ts'

/** The specialist that leads the others. It has one model, and Pi runs it. */
export const TEAM_LEAD = 'lead'
/** The main chat's card. No specialist can have this id, since it holds a space. */
export const MAIN_CHAT = 'main chat'

interface SpecialistsOverviewProps {
  settings: SpecialistSettings
  /** What the main chat runs with. It is Hobkin's own model, saved apart from the specialists. */
  chat: TierModel
  choices: readonly ModelChoice[]
  /** The name of a new specialty is being written. */
  naming: boolean
  setNaming: (naming: boolean) => void
  /** Why a name cannot be used, or null when it can. */
  problemWith: (label: string) => string | null
  onAdd: (label: string) => void
  onOpenChat: () => void
  onOpen: (role: SpecialistRole) => void
  onBalance: (balance: boolean) => void
}

/** The main chat, the team lead and every specialist, each a card that opens its models. */
export function SpecialistsOverview({ settings, chat, choices, naming, setNaming, problemWith, onAdd, onOpenChat, onOpen, onBalance }: SpecialistsOverviewProps) {
  const lead = settings.roles.find(({ id }) => id === TEAM_LEAD)
  const specialists = settings.roles.filter(({ id }) => id !== TEAM_LEAD)
  return (
    <>
      <Rise className="grid grid-cols-2 gap-3">
        <RoleCard id={MAIN_CHAT} label="Main chat" model={chat} note="The conversation you have with Hobkin" choices={choices} onOpen={onOpenChat} />
        {lead ? <RoleCard id={lead.id} label={lead.label} model={lead.models[0]} note="Gives work to the specialists and checks it" choices={choices} onOpen={() => onOpen(lead)} /> : null}
      </Rise>

      <Rise className="flex h-12 items-end justify-between gap-3 pb-1">
        <h3 className="pb-1 text-[17px] leading-tight font-semibold tracking-tight">Specialists</h3>
        {/* The name is written where the button was, so no card moves. */}
        {naming ? (
          <NameForm problemWith={problemWith} onAdd={onAdd} onCancel={() => setNaming(false)} />
        ) : (
          <Button variant="ghost" className="-mr-3.5" onClick={() => setNaming(true)}>
            <Plus aria-hidden="true" />
            Add specialty
          </Button>
        )}
      </Rise>

      <Rise className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        {specialists.map((role) => (
          <RoleCard key={role.id} id={role.id} label={role.label} model={role.models[0]} note={otherModels(role.models, choices)} choices={choices} onOpen={() => onOpen(role)} />
        ))}
      </Rise>

      <Rise>
        <label className="mt-3 flex cursor-pointer items-center justify-between gap-6 rounded-3xl bg-surface px-4 py-3">
          <span>
            <span className="block text-[15px] leading-tight font-semibold tracking-tight">Balance subscriptions</span>
            <span className="mt-0.5 block text-[12px] leading-snug text-muted-foreground">When a subscription runs low, use another model you picked for the same specialty.</span>
          </span>
          <Switch aria-label="Balance subscriptions" checked={settings.balance} onCheckedChange={onBalance} />
        </label>
      </Rise>
    </>
  )
}

interface RoleCardProps {
  id: string
  label: string
  /** The preferred model. */
  model: TierModel | undefined
  note: string
  choices: readonly ModelChoice[]
  onOpen: () => void
}

function RoleCard({ id, label, model, note, choices, onOpen }: RoleCardProps) {
  const words = model ? modelWords(model, choices) : null
  return (
    <button
      type="button"
      data-specialist={id}
      onClick={onOpen}
      className="flex min-w-0 flex-col gap-2.5 rounded-3xl bg-surface p-4 text-left outline-offset-0 transition-[background-color,transform] duration-[160ms] ease-[ease] hover:bg-surface-2 active:scale-[0.99]"
    >
      <span className="flex w-full items-center justify-between gap-2">
        <span className="min-w-0 truncate text-[17px] leading-tight font-semibold tracking-tight" title={label}>{label}</span>
        <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden="true" />
      </span>
      <span className="flex w-full items-center gap-2 rounded-2xl bg-background px-3 py-2.5">
        <span className="min-w-0 flex-1">
          <span className="eyebrow block truncate">{words?.from ?? 'Model'}</span>
          <span className="block truncate text-[14px] font-medium" title={words?.name}>{words?.name ?? 'None picked'}</span>
        </span>
        {model ? <span className="shrink-0 rounded-full bg-surface-2 px-2 text-[11px] leading-5 font-medium">{model.effort === 'default' ? 'usual' : model.effort}</span> : null}
      </span>
      <span className="w-full truncate text-[12px] text-muted-foreground" title={note}>{note}</span>
    </button>
  )
}

function NameForm({ problemWith, onAdd, onCancel }: { problemWith: (label: string) => string | null; onAdd: (label: string) => void; onCancel: () => void }) {
  const [label, setLabel] = useState('')
  const [problem, setProblem] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  useEffect(() => input.current?.focus(), [])
  return (
    <form
      className="flex min-w-0 items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault()
        const why = problemWith(label)
        setProblem(why)
        if (why) input.current?.focus()
        else onAdd(label.trim())
      }}
    >
      {problem ? <p role="alert" className="min-w-0 truncate text-[12px] text-bad-fg" title={problem}>{problem}</p> : null}
      <input
        type="text"
        ref={input}
        value={label}
        onChange={(event) => {
          setLabel(event.target.value)
          setProblem(null)
        }}
        maxLength={40}
        placeholder="Specialty name"
        aria-label="Specialty name"
        aria-invalid={problem !== null}
        autoComplete="off"
        spellCheck={false}
        className="h-8 w-52 min-w-0 rounded-full border-[1.5px] border-input bg-surface px-3.5 text-[13px] outline-none transition-colors duration-[160ms] ease-[ease] placeholder:text-muted-foreground focus:border-ring"
      />
      <Button type="button" variant="ghost" onClick={onCancel}>Cancel</Button>
      <Button type="submit" variant="outline">Add</Button>
    </form>
  )
}
