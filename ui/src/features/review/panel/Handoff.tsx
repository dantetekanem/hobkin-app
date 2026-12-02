import { useState } from 'react'
import { createHandoff, HANDOFF_LIMIT, readHandoff, type ReviewHandoff } from '#shared/review/handoff.ts'
import { whereInWords, type Note } from '#shared/review/notes.ts'
import type { Review } from '#shared/review/types.ts'

export function Handoff({ review, notes }: { review: Review; notes: readonly Note[] }) {
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set())
  const [next, setNext] = useState('')
  const [json, setJson] = useState('')
  const [received, setReceived] = useState<ReviewHandoff | null>(null)
  const [error, setError] = useState('')
  const run = (action: () => void) => {
    setError('')
    try { action() } catch { setError('Could not read or create this review handoff. Check the format and size.') }
  }
  const matches = received?.head === review.change.head && received.snapshot === review.snapshot
  return (
    <details className="border-t border-border px-4 py-3 text-sm">
      <summary>Review handoff</summary>
      <p className="my-2 text-muted-foreground">Select notes, then review the generated text before sharing it yourself. Summary and selected text may contain sensitive information.</p>
      {notes.map((note) => (
        <label key={note.id} className="my-1 flex gap-2">
          <input type="checkbox" checked={selected.has(note.id)} onChange={(event) => setSelected((previous) => {
            const updated = new Set(previous)
            if (event.target.checked) updated.add(note.id)
            else updated.delete(note.id)
            return updated
          })} />
          <span className="whitespace-pre-wrap break-all">{note.intent}: {note.text}</span>
        </label>
      ))}
      <label className="block">Next step
        <textarea className="w-full rounded border border-border p-2" value={next} onChange={(event) => setNext(event.target.value)} />
      </label>
      <button type="button" className="underline" onClick={() => run(() => {
        setReceived(null)
        setJson(JSON.stringify(createHandoff(review, notes, selected, next)))
      })}>Generate shareable text</button>
      <label className="mt-2 block">Copy or paste handoff JSON
        <textarea className="w-full rounded border border-border p-2" rows={5} maxLength={HANDOFF_LIMIT} value={json} onChange={(event) => { setJson(event.target.value); setReceived(null) }} />
      </label>
      <button type="button" className="underline" onClick={() => run(() => { setReceived(null); setReceived(readHandoff(json)) })}>Read imported handoff</button>
      {error && <p role="alert">{error}</p>}
      {received && <section className="mt-2 space-y-2 whitespace-pre-wrap break-all" aria-label="Imported handoff (read-only)">
        <h3 className="font-semibold">{received.title} (read-only)</h3>
        <p>{received.summary}</p>
        <p>{matches ? 'Same review snapshot' : `Different review snapshot (${received.head}); anchors are not resolved here.`}</p>
        {received.notes.map((note) => <div key={note.id}>
          <p className="text-muted-foreground">{note.intent}: {matches ? whereInWords(review, note) : `${note.step} · ${JSON.stringify(note.target)}`}</p>
          <p>{note.text}</p>
        </div>)}
        <h4 className="font-semibold">Next step</h4>
        <p>{received.handoff}</p>
      </section>}
    </details>
  )
}
