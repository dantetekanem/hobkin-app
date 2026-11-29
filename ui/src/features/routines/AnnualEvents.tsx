import { useState } from 'react'
import type { CommandArgs } from '#shared/commands/registry.ts'
import { Button } from '@/components/ui/button.tsx'
import { useRoutines } from './store.ts'
import type { Routine } from './types.ts'

type Draft = CommandArgs<'routine.events'>
const field = 'min-w-0 rounded-lg border border-input bg-background px-2 py-1 text-sm'

export function AnnualEvents({ routine }: { routine: Routine }) {
  const save = useRoutines(state => state.saveEvents)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)
  const events = routine.events ?? []
  function edit() {
    if (!routine.expectedDefinition || typeof routine.at !== 'string') return
    setError('')
    setDraft({ id: routine.id, expectedDefinition: routine.expectedDefinition, at: routine.at,
      events: events.map(({ id, label, date, daysBefore }) => ({ id, label, date, daysBefore })) })
  }
  if (!draft) return <div className="grid gap-2">
    <p className="text-sm">Annual occasions · {routine.at} · {routine.timezone}</p>
    <ul>{events.map(row => <li key={row.id} className="text-sm"><strong>{row.label}</strong> · {row.date} · {row.daysBefore === 0 ? 'On the day' : `${row.daysBefore} days before`}</li>)}</ul>
    <Button variant="outline" size="sm" disabled={!routine.expectedDefinition} onClick={edit}>Edit occasions</Button>
  </div>
  const update = (id: string, change: Partial<Draft['events'][number]>) => setDraft({ ...draft, events: draft.events.map(row => row.id === id ? { ...row, ...change } : row) })
  return <form onSubmit={async e => {
    e.preventDefault()
    setSaving(true)
    try {
      const refusal = await save(draft)
      if (refusal) setError(refusal)
      else setDraft(null)
    } finally { setSaving(false) }
  }}>
    <fieldset disabled={saving} className="grid gap-3">
      <label>Reminder time ({routine.timezone}) <input required className={field} type="time" value={draft.at} onChange={e => setDraft({ ...draft, at: e.target.value })} /></label>
      {draft.events.map((row, i) => <fieldset key={row.id} className="grid gap-1 rounded-lg border p-2">
        <legend className="text-xs">Occasion {i + 1}</legend>
        <label>Name <input className={field} required maxLength={160} value={row.label} onChange={e => update(row.id, { label: e.target.value })} /></label>
        <label>Month-day <input className={field} required placeholder="MM-DD" pattern="[0-9]{2}-[0-9]{2}" value={row.date} onChange={e => update(row.id, { date: e.target.value })} /></label>
        <label>Days before <input className={field} required type="number" min={0} max={365} value={Number.isFinite(row.daysBefore) ? row.daysBefore : ''} onChange={e => update(row.id, { daysBefore: e.target.valueAsNumber })} /></label>
        <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${row.label || 'occasion ' + (i + 1)}`} onClick={() => setDraft({ ...draft, events: draft.events.filter(other => other.id !== row.id) })}>Remove occasion</Button>
      </fieldset>)}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="outline" size="sm" disabled={draft.events.length >= 100} onClick={() => setDraft({ ...draft, events: [...draft.events, { id: crypto.randomUUID(), label: '', date: '', daysBefore: 0 }] })}>Add occasion</Button>
        <Button type="submit" size="sm" disabled={!draft.events.length}>{saving ? 'Saving…' : 'Save'}</Button>
        <Button type="button" variant="ghost" size="sm" onClick={() => setDraft(null)}>Cancel</Button>
      </div>
      {error && <p role="alert">{error}</p>}
    </fieldset>
  </form>
}
