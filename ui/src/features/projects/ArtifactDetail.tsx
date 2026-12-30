import { ArrowUpRight, Check, Copy, Pencil } from 'lucide-react'
import { useMemo, useState } from 'react'
import Markdown from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { scrubText } from '#shared/integrations/redact.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@/components/ui/dialog.tsx'
import { Input } from '@/components/ui/input.tsx'
import { editionChanges, fileKind, validLocation, webAddress, type Edition, type LocalArtifact } from './artifact-shelf.ts'
import type { Artifact } from './artifacts.ts'

const area = 'w-full resize-y rounded-lg border border-input bg-background px-3 py-2 text-sm'
const field = 'flex min-w-0 flex-col gap-1.5 text-[13px] font-medium'

export function ArtifactEditor({ item, root, onSave, onClose }: {
  item?: LocalArtifact; root: string | null; onSave: (item: LocalArtifact) => void; onClose: () => void
}) {
  const current = item?.editions.at(-1)
  const [title, setTitle] = useState(current?.title ?? '')
  const [ref, setRef] = useState(current?.location ?? '')
  const [label, setLabel] = useState(current?.label ?? '')
  const [body, setBody] = useState(current?.body ?? '')
  const source = ref.trim()
  const location = root && source.startsWith(`${root}/`) ? source.slice(root.length + 1) : source
  const invalid = !!source && !validLocation(location)
  const sensitive = [title, label, body].some(value => value !== scrubText(value))
  const same = current && current.title === title.trim() && current.label === label.trim() && current.location === location && current.body === body.trim()
  const disabled = same || invalid || sensitive || !title.trim() || (!location && !body.trim())
  return <Dialog open onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent className="max-h-[90vh] overflow-auto p-6 sm:max-w-lg">
      <DialogTitle>{current ? 'Save a new version' : 'Add an artifact'}</DialogTitle>
      <DialogDescription>Write a document or record a reference. Only your entries are saved on this device. Don’t include secrets.</DialogDescription>
      <form className="flex min-w-0 flex-col gap-4" onSubmit={event => {
        event.preventDefault()
        if (disabled) return
        const edition: Edition = { title: title.trim(), location, label: label.trim(), body: body.trim(), at: new Date().toISOString(), reviewed: false }
        onSave({ id: item?.id ?? crypto.randomUUID(), editions: [...item?.editions ?? [], edition] })
      }}>
        <label className={field}>Title<Input autoFocus required maxLength={200} value={title} onChange={e => setTitle(e.target.value)} /></label>
        <label className={field}>Project path or HTTPS link
          <Input placeholder="releases/build.zip or https://…" value={ref} maxLength={2048} aria-invalid={invalid} onChange={e => setRef(e.target.value)} />
          <span className="text-xs font-normal text-muted-foreground">{invalid ? 'Use a relative, non-private path or HTTPS without credentials, query or fragment.' : `${fileKind(location)} · References don’t load files or websites.`}</span>
        </label>
        <label className={field}>Version or release tag<Input maxLength={100} placeholder="Optional, e.g. 1.2-rc1" value={label} onChange={e => setLabel(e.target.value)} /></label>
        <label className={field}>{location ? 'What changed or how to check it' : 'Document · Markdown'}
          <textarea className={area} rows={7} maxLength={32000} required={!location} value={body} onChange={e => setBody(e.target.value)} />
        </label>
        {sensitive && <p role="alert">Remove possible credentials or long opaque values before saving.</p>}
        <Button className="self-end" type="submit" disabled={disabled}>{current ? 'Save new version' : 'Add artifact'}</Button>
      </form>
    </DialogContent>
  </Dialog>
}

// The regular report renderer can resolve local media and web cards. This preview is inert:
// no raw HTML, images, active links, embeds, diagram execution or syntax plug-ins.
const elements = ['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ol', 'ul', 'li', 'em', 'strong', 'del', 'hr', 'br', 'pre', 'code', 'blockquote', 'table', 'thead', 'tbody', 'tr', 'th', 'td']
function Document({ body }: { body: string }) {
  const [raw, setRaw] = useState(false)
  return <section className="min-w-0 rounded-xl border bg-background p-4">
    <div className="mb-3 flex items-center justify-between gap-2">
      <span className="eyebrow">{raw ? 'Markdown' : 'Preview'}</span>
      <Button size="sm" variant="ghost" aria-pressed={raw} onClick={() => setRaw(!raw)}>{raw ? 'Show preview' : 'Show Markdown'}</Button>
    </div>
    <div tabIndex={0} aria-label="Document content" className="max-h-[46vh] overflow-auto text-[14px] leading-relaxed wrap-anywhere select-text [&_blockquote]:border-l-2 [&_blockquote]:pl-3 [&_code]:text-[13px] [&_li]:my-1 [&_ol]:list-decimal [&_ol]:pl-5 [&_p]:my-2 [&_pre]:overflow-auto [&_pre]:rounded-md [&_pre]:bg-tone-1 [&_pre]:p-3 [&_td]:border [&_td]:p-2 [&_th]:border [&_th]:p-2 [&_ul]:list-disc [&_ul]:pl-5 [&_:is(h1,h2,h3,h4)]:mt-3 [&_:is(h1,h2,h3,h4)]:font-heading [&_:is(h1,h2,h3,h4)]:text-base [&_:is(h1,h2,h3,h4)]:font-semibold">
      {raw ? <pre className="whitespace-pre-wrap">{body}</pre> : <Markdown skipHtml allowedElements={elements} unwrapDisallowed remarkPlugins={[remarkGfm]}>{body}</Markdown>}
    </div>
  </section>
}

function LocalNote({ row, temporary, onSave }: { row: Artifact; temporary: boolean; onSave: (value: string) => void }) {
  const [draft, setDraft] = useState(row.note ?? '')
  const sensitive = scrubText(draft) !== draft
  const unchanged = draft.trim() === (row.note ?? '')
  return <div className="flex flex-col gap-2 border-t pt-4">
    <label className={field}>Local note · {row.table ? 'on this table' : row.version === 'Unversioned' || row.version === 'Default branch' ? 'on this reference' : 'on this version'}
      <textarea className={area} aria-label="Local note" placeholder="What should you check next?" rows={2} maxLength={4000} value={draft} onInput={e => setDraft(e.currentTarget.value)} />
    </label>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span role="status" className="text-[12px] text-muted-foreground">{sensitive ? 'Remove possible credentials.' : temporary ? 'Temporary only. Not saved.' : unchanged && row.note ? 'Saved locally' : 'Only on this device. No change to Work.'}</span>
      <Button size="sm" variant="secondary" disabled={sensitive || unchanged} onClick={() => onSave(draft.trim())}>{row.note && !draft.trim() ? 'Clear note' : 'Save note'}</Button>
    </div>
  </div>
}

export function ArtifactDetail({ row, temporary, root, onOpen, onEdit, onNote, onReview, onTable }: {
  row: Artifact; temporary: boolean; root: string | null; onOpen: (source: NonNullable<Artifact['target']> | string) => void
  onEdit: (item: LocalArtifact) => void; onNote: (value: string) => void; onReview: (item: LocalArtifact) => void; onTable: (id: string) => void
}) {
  const [copy, setCopy] = useState('')
  const { target, local, table } = row
  const changes = useMemo(() => local && editionChanges(local.editions), [local])
  const url = local && row.location ? webAddress(row.location) : null
  const location = url ?? (local && row.location && root ? `${root}/${row.location}` : row.location)
  return <article aria-label={row.title} className="flex min-w-0 flex-col gap-4 rounded-xl bg-surface p-4 @min-[640px]:p-6">
    <div className="flex flex-wrap items-center gap-2">
      <span className="mr-auto text-[13px] text-muted-foreground">{row.source} · {row.status}{row.needsReview && !local ? ' · Needs review' : ''}</span>
      {target && <Button variant="secondary" onClick={() => onOpen(target)}>{target.type === 'review' ? 'Open prepared diff' : target.type === 'proof' ? 'Open proof' : 'Open report'} <ArrowUpRight /></Button>}
      {row.pull && <Button variant="outline" title={row.pull} onClick={() => { if (row.pull) onOpen(row.pull) }}>Open pull request <ArrowUpRight /></Button>}
      {table && <Button variant="secondary" onClick={() => onTable(table)}>Open table <ArrowUpRight /></Button>}
      {local && <>
        <Button size="sm" variant="outline" onClick={() => onEdit(local)}><Pencil />New version</Button>
        <Button size="sm" variant="secondary" aria-pressed={!row.needsReview} onClick={() => onReview(local)}><Check />{row.needsReview ? 'Mark reviewed locally' : 'Reopen review'}</Button>
      </>}
    </div>
    <h2 className="font-heading text-xl leading-tight font-semibold wrap-anywhere select-text">{row.title}</h2>
    <dl className="grid grid-cols-1 gap-x-5 gap-y-2 text-[13px] wrap-anywhere select-text @min-[580px]:grid-cols-[minmax(88px,auto)_1fr] [&_dt]:text-muted-foreground">
      <dt>Version</dt><dd className="font-mono text-xs">{row.version}</dd>
      {row.at && <><dt>Recorded</dt><dd>{new Date(row.at).toLocaleString()}</dd></>}
      {location && <><dt>{local ? 'Reference' : 'Source'}</dt><dd className="font-mono text-xs">{location}</dd></>}
      {row.pull && <><dt>Pull request</dt><dd className="font-mono text-xs">{row.pull}</dd></>}
      {row.details?.map(([name, value]) => <div className="contents" key={name}><dt>{name}</dt><dd className="whitespace-pre-wrap">{value}</dd></div>)}
    </dl>
    {local && location && <div className="flex flex-wrap items-center gap-2">
      {url && <Button variant="outline" onClick={() => onOpen(url)}>Open website <ArrowUpRight /></Button>}
      <Button variant="ghost" size="sm" onClick={async () => {
        try { await navigator.clipboard.writeText(location); setCopy('Copied') } catch { setCopy('Select the reference above to copy it.') }
      }}><Copy />Copy {url ? 'link' : 'path'}</Button>
      <span role="status" className="text-xs text-muted-foreground">{copy || 'Reference only. Contents haven’t been checked.'}</span>
    </div>}
    {changes && <details className="text-[13px]">
      <summary className="cursor-pointer font-medium">Changes since the previous version</summary>
      <pre tabIndex={0} className="mt-2 max-h-60 overflow-auto rounded-md bg-tone-1 p-3 wrap-anywhere whitespace-pre-wrap select-text">{changes}</pre>
    </details>}
    {row.markdown && <Document body={row.markdown} />}
    {local && local.editions.length > 1 && <details>
      <summary className="cursor-pointer font-medium">Earlier versions · {local.editions.length - 1}</summary>
      {local.editions.slice(0, -1).toReversed().map((version, i) => <div key={local.editions.length - i} className="mt-3 border-l-2 pl-3 text-[13px] wrap-anywhere whitespace-pre-wrap select-text">
        <p>v{local.editions.length - i - 1} · {version.title} {version.label} · {new Date(version.at).toLocaleString()} · {version.reviewed ? 'Reviewed locally' : 'Not reviewed'}</p>
        <code>{version.location}</code><p>{version.body}</p>
      </div>)}
    </details>}
    {row.detached && <p className="text-[13px] text-muted-foreground">The original version isn’t in the current list. This note is kept separately.</p>}
    <LocalNote row={row} temporary={temporary} onSave={onNote} />
  </article>
}
