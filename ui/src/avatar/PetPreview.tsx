import { useState } from 'react'
import { useSettings } from '../features/settings/store.ts'
import { readPetReply, petKey } from './custom-pet.ts'
import { Hob } from './Hob.tsx'
import { MOODS, type Mood } from './moods.tsx'

/** A reply is only a proposal. Even a revised design needs a click to replace the saved drawing. */
export function PetPreview({ text }: { text: string }) {
  const [mood, setMood] = useState<Mood>('idle')
  const [note, setNote] = useState('')
  const selected = useSettings(state => state.pet)
  const library = useSettings(state => state.customPets)
  const pet = readPetReply(text)
  if (!pet) return <p className="rounded-xl border border-border p-3 text-sm text-muted-foreground">No pet preview yet. If the reply is finished, ask hobkin to correct the drawing.</p>
  const saved = library.find(p => p.id === pet.id)
  const revision = saved && JSON.stringify(saved) !== JSON.stringify(pet)
  const wearing = selected === petKey(pet) && !revision
  return (
    <section aria-label={`${pet.name} preview`} className="mb-3 flex flex-wrap items-center gap-3 rounded-2xl border border-border bg-surface p-3">
      <Hob design={pet} mood={mood} size={84} title={pet.name} />
      <div className="flex min-w-0 flex-1 flex-col items-start gap-2">
        <strong className="break-words">{pet.name}</strong>
        <label className="text-xs text-muted-foreground">Preview mood <select value={mood} onChange={e => setMood(e.target.value as Mood)} className="rounded-md border border-border bg-surface px-1 py-0.5 text-foreground">{MOODS.map(m => <option key={m}>{m}</option>)}</select></label>
        <button type="button" data-chat-inline-offer disabled={wearing} className="rounded-full border border-border-strong px-3 py-1 text-sm hover:bg-tone-1 disabled:text-muted-foreground" onClick={() => setNote(useSettings.getState().wearPet(pet) ? '' : 'Your pet library is full. Remove a saved pet in Settings first.')}>{wearing ? 'In use' : revision ? `Replace ${saved.name} and use` : `Use ${pet.name}`}</button>
        {note && <p role="status" className="text-xs">{note}</p>}
      </div>
    </section>
  )
}
