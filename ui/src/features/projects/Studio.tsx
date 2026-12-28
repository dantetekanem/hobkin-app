import { ArrowLeft, ArrowRight, Check, ChevronLeft, ChevronRight, FileText, Film, Images, Link2, MapPin, Maximize2, MessageCircle, Minimize2, Pencil, Plus, RotateCcw, Send, StickyNote, Unlink, X } from 'lucide-react'
import { useEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button } from '@/components/ui/button.tsx'
import { loadShown, whenNearView } from '../viewer/shown-file.ts'
import { useFile } from '../viewer/use-file.ts'
import { addLink, boardMove, fingerprint, itemPath, newTake, related, review, sourceStatus, type Item, type Pin, type Project } from './model.ts'

export const numberOf = (n: number) => String(n).padStart(2, '0')
export const decisions = { open: 'For review', keep: 'Kept', revise: 'Needs work' }
export const kindIcon = { Art: Images, Note: StickyNote, File: FileText }

/** The viewer coalesces simultaneous reads of the same still (strip, stage and comparison). */
function usePicture(path: string | null) {
  const box = useRef<HTMLDivElement>(null)
  const [read, setRead] = useState<{ path: string; url: string | null }>()
  useEffect(() => {
    if (!path || !box.current) return
    let current = true
    const stop = whenNearView(box.current, () => {
      void loadShown(path).then(file => {
        if (current) setRead({ path, url: file.kind === 'picture' ? file.url : null })
      })
    })
    return () => { current = false; stop() }
  }, [path])
  return { box, url: read?.path === path ? read.url : undefined }
}

export function Thumbnail({ project, item }: { project: Project; item: Item }) {
  const { box, url } = usePicture(item.kind === 'Art' ? itemPath(project, item.path) : null)
  const Icon = kindIcon[item.kind]
  return <div ref={box} className="absolute inset-0 grid place-items-center overflow-hidden bg-tone-1 text-muted-foreground">
    {url ? <img src={url} draggable={false} alt="" className="size-full object-cover" /> : <Icon size={24} strokeWidth={1.5} />}
  </div>
}

function useSource(project: Project, item: Item) {
  const path = itemPath(project, item.path)
  const picture = usePicture(item.kind === 'Art' ? path : null)
  const file = useFile(item.kind === 'File' ? path : null)
  return { ...picture, path, file }
}

type Source = ReturnType<typeof useSource>

function useFingerprint({ file, url }: Source) {
  const ready = file.status === 'ready' ? file.file : null
  const image = ready ? ready.kind === 'image' : true
  const content = ready ? ready.kind === 'image' ? ready.url : ready.text : url
  const [result, setResult] = useState<{ content: string; image: boolean; stamp: string }>()
  useEffect(() => {
    if (content == null) return
    let current = true
    void fingerprint(content, image).then(stamp => {
      if (current) setResult({ content, image, stamp })
    }, () => { if (current) setResult({ content, image, stamp: '' }) })
    return () => { current = false }
  }, [content, image])
  return result && result.content === content && result.image === image ? result.stamp : undefined
}

function Reference({ project, item }: { project: Project; item: Item }) {
  const source = useSource(project, item)
  return <div className="relative grid min-h-0 min-w-0 grid-rows-[1fr_auto] gap-1">
    <Preview item={item} source={source} />
    <p className="truncate text-center text-[12px] text-muted-foreground">Reference only · {item.title}</p>
  </div>
}

function Preview({ item, source, pin, onPin, jump }: {
  item: Item; source: Source; pin?: Pin; onPin?: (pin: Pin) => void; jump?: (index: number) => void
}) {
  const { box, url, path, file } = source
  if (item.kind === 'File' && path) {
    if (file.status !== 'ready') return <p role="status" className="p-6 text-muted-foreground">{file.status === 'loading' ? 'Reading file…' : file.reason}</p>
    return file.file.kind === 'image' ? <img src={file.file.url} alt={file.file.name} className="size-full object-contain" />
      : <pre tabIndex={0} className="size-full min-h-0 overflow-auto rounded-lg bg-code-bg p-5 font-mono text-[13px] leading-relaxed break-words whitespace-pre-wrap select-text">{file.file.text}</pre>
  }
  if (item.kind !== 'Art') return (
    <article className="m-auto max-h-full w-full max-w-[64ch] overflow-auto rounded-xl bg-surface p-8 select-text">
      <h3 className="font-heading text-2xl font-semibold tracking-tight">{item.title}</h3>
      <p className="mt-5 text-[16px] leading-relaxed whitespace-pre-wrap">{item.body}</p>
    </article>
  )
  const locate = (point: Pin) => ({ left: `${point.x * 100}%`, top: `${point.y * 100}%` })
  const marker = 'absolute grid size-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-primary font-mono text-[12px] font-semibold text-primary-foreground shadow-panel ring-2 ring-black/40'
  return <div ref={box} className="grid size-full min-h-0 min-w-0 place-items-center [container-type:size]">
    {url ? <div className="relative overflow-hidden rounded-xl">
      <img src={url} alt={item.title} draggable={false} className="block max-h-[100cqh] max-w-[100cqw]" />
      {onPin && <button type="button" aria-label="Pin a comment on the image" title="Click to pin a comment" className="absolute inset-0 cursor-crosshair rounded-xl outline-offset-[-4px]" onClick={event => {
        const r = event.currentTarget.getBoundingClientRect()
        const fraction = (d: number, extent: number) => extent && event.detail ? Math.max(0, Math.min(1, d / extent)) : 0.5
        onPin({ x: fraction(event.clientX - r.left, r.width), y: fraction(event.clientY - r.top, r.height) })
      }} />}
      {jump && item.comments.map(({ pin, text }, index) => pin && <button type="button" key={index} className={marker} style={locate(pin)} title={text} aria-label={`Comment ${index + 1}: ${text}`} onClick={() => jump(index)}>{index + 1}</button>)}
      {pin && <span className={`${marker} pointer-events-none`} style={locate(pin)}><Plus size={15} /></span>}
    </div> : <div className="max-w-sm p-5 text-center text-muted-foreground">
      <Images className="mx-auto mb-3" size={36} strokeWidth={1.3} />
      <p className="font-heading text-lg text-foreground">{item.title}</p>
      <p className="mt-1 text-[13px] break-words">{url === undefined && path ? 'Loading artwork…' : `Image unavailable. Check the source in Edit: ${item.path}`}</p>
    </div>}
  </div>
}

type StudioProps = {
  project: Project; item: Item; sequence: string[]; onSelect: (id: string) => void; onSave: (next: Project) => void
  onEdit: () => void; onHistory: () => void; onHandoff: () => void
}

export function Studio(props: StudioProps) {
  const { project, item, sequence, onSelect, onSave, onEdit, onHistory, onHandoff } = props
  const [focus, setFocus] = useState(false)
  const [other, setOther] = useState('')
  const [drafts, setDrafts] = useState<Record<string, { text: string; pin?: Pin }>>({})
  const source = useSource(project, item)
  const stamp = useFingerprint(source)
  const status = sourceStatus(item, stamp)
  const checked = stamp ? { ...item, stamp } : item
  const key = `${item.id}:${item.previous.length}:${stamp ?? ''}`
  const draft = drafts[key] ?? { text: '' }
  const comment = useRef<HTMLTextAreaElement>(null)
  const comments = useRef<HTMLOListElement>(null)
  const current = useRef<HTMLButtonElement>(null)
  const index = sequence.indexOf(item.id)
  const placed = project.board.indexOf(item.id)
  const byId = new Map(project.items.map(i => [i.id, i]))
  const comparison = other !== item.id ? byId.get(other) : undefined
  const links = related(project, item.id)
  const available = project.items.filter(i => i.id !== item.id && !links.includes(i))
  const update = (next: Item) => onSave({ ...project, items: project.items.map(i => i.id === item.id ? next : i) })
  const move = (by: number) => onSave({ ...project, board: boardMove(project.board, item.id, by) })
  const step = (by: number) => { const id = sequence[index + by]; if (id) onSelect(id) }
  const toggle = placed < 0 ? 'Add to storyboard' : 'Take off storyboard'
  const changeFrame = (event: KeyboardEvent) => {
    if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.nativeEvent.isComposing) return
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return
    if ((event.target as HTMLElement).closest('textarea, input, select, pre')) return
    event.preventDefault()
    step(event.key === 'ArrowLeft' ? -1 : 1)
  }
  useEffect(() => { current.current?.scrollIntoView({ block: 'nearest', inline: 'nearest' }) }, [index, item.id])

  return <div onKeyDown={changeFrame} className="flex min-h-0 min-w-0 flex-1 flex-col overflow-auto @min-[800px]:flex-row @min-[800px]:overflow-hidden">
    <div className="flex min-h-[420px] min-w-0 flex-1 flex-col gap-3 px-4 pt-2 pb-4 @min-[800px]:min-h-0 @min-[1040px]:px-6">
      <div className="flex flex-wrap items-center gap-1.5">
        <Button size="icon" variant="ghost" aria-label="Previous frame" disabled={index <= 0} onClick={() => step(-1)}><ChevronLeft /></Button>
        <span className="font-mono text-xs tabular-nums" aria-live="polite">{numberOf(index + 1)} <span className="text-muted-foreground">/ {numberOf(sequence.length)}</span></span>
        <Button size="icon" variant="ghost" aria-label="Next frame" disabled={index >= sequence.length - 1} onClick={() => step(1)}><ChevronRight /></Button>
        <span className="mx-1 min-w-0 flex-1 truncate font-heading font-medium">{item.title}</span>
        {project.items.length > 1 && <select aria-label="Compare with" className="max-w-40 rounded-full bg-tone-1 px-3 py-1.5 text-[13px]" value={comparison?.id ?? ''} onChange={e => setOther(e.target.value)}>
          <option value="">Compare with…</option>
          {project.items.map(i => i.id !== item.id && <option key={i.id} value={i.id}>{i.title}</option>)}
        </select>}
        <Button size="icon" variant="ghost" aria-label={focus ? 'Show inspector' : 'Hide inspector'} title={focus ? 'Show inspector' : 'Hide inspector'} onClick={() => setFocus(!focus)}>{focus ? <Minimize2 /> : <Maximize2 />}</Button>
      </div>
      <div className={`grid min-h-0 flex-1 grid-rows-1 gap-2 overflow-hidden rounded-xl bg-tone-3 p-2 ${comparison ? 'grid-cols-2' : 'grid-cols-1'}`}>
        <Preview source={source} item={item} pin={draft.pin} onPin={status !== 'current' ? undefined : pin => {
          setFocus(false)
          setDrafts({ ...drafts, [key]: { ...draft, pin } })
          requestAnimationFrame(() => comment.current?.focus())
        }} jump={status !== 'current' ? undefined : index => {
          setFocus(false)
          requestAnimationFrame(() => comments.current?.children[index]?.scrollIntoView({ block: 'center' }))
        }} />
        {comparison && <Reference project={project} item={comparison} />}
      </div>
      <div className="flex items-center gap-2 overflow-x-auto px-1 py-1" aria-label="Filmstrip">
        {sequence.map((id, at) => {
          const i = byId.get(id)
          if (!i) return null
          const selected = id === item.id
          return <button key={id} type="button" ref={selected ? current : null} aria-label={`${at + 1}. ${i.title}`} aria-current={selected} title={i.title} onClick={() => onSelect(id)} className="group relative aspect-[16/10] w-[clamp(84px,11cqw,148px)] shrink-0 overflow-hidden rounded-lg ring-offset-2 ring-offset-background hover:ring-1 hover:ring-border-strong aria-current:ring-2 aria-current:ring-foreground">
            <Thumbnail project={project} item={i} />
            <span className="absolute bottom-1 left-1 rounded-md bg-surface px-1.5 font-mono text-[11px] group-aria-current:bg-primary group-aria-current:text-primary-foreground">{numberOf(at + 1)}</span>
            {i.decision !== 'open' && (!selected || status === 'current') && <span className="absolute top-1 right-1 rounded-full bg-surface p-0.5" title={decisions[i.decision]}>{i.decision === 'keep' ? <Check size={14} className="text-ok-fg" /> : <RotateCcw size={14} className="text-warn-fg" />}</span>}
          </button>
        })}
      </div>
    </div>
    {!focus && <aside key={key} aria-label="Inspector" className="flex shrink-0 flex-col gap-5 border-t bg-surface p-5 @min-[800px]:w-[clamp(290px,27cqw,375px)] @min-[800px]:overflow-y-auto @min-[800px]:border-t-0 @min-[800px]:border-l">
      <div>
        <div className="flex items-center gap-1 text-[12px] text-muted-foreground">
          <span className="eyebrow">{item.kind}</span><span>·</span>
          <button className="underline-offset-2 hover:underline" onClick={onHistory}>Take {numberOf(item.previous.length + 1)}</button>
          <Button className="ml-auto" variant="ghost" size="sm" onClick={onEdit}><Pencil /> Edit</Button>
        </div>
        <h2 className="mt-2 font-heading text-[23px] leading-tight font-semibold tracking-tight break-words">{item.title}</h2>
        {item.body && item.kind !== 'Note' && <p className="mt-2 leading-relaxed break-words whitespace-pre-wrap select-text">{item.body}</p>}
        {item.path && <p title={item.path} className="mt-2 truncate font-mono text-[11px] text-muted-foreground select-text">{item.path}</p>}
      </div>
      {status === 'changed' ? <div role="status" className="flex flex-col gap-3 text-[13px]">
        <p>This file changed. The previous decision and comments belong to the earlier version.</p>
        <Button onClick={() => update(newTake(item, item, Date.now()))}>Start a new take</Button>
      </div> : status === 'waiting' ? <p role="status" className="text-[13px] text-muted-foreground">{stamp === '' ? 'Could not verify the source.' : 'Review is available once the source is loaded and checked.'}</p> : <>
      <div className="flex flex-wrap items-center gap-2">
        <Button variant={item.decision === 'keep' ? 'default' : 'outline'} aria-label="Keep" aria-pressed={item.decision === 'keep'} onClick={() => update(review(checked, 'keep'))}><Check />Keep</Button>
        <Button variant={item.decision === 'revise' ? 'default' : 'outline'} aria-label="Needs work" aria-pressed={item.decision === 'revise'} onClick={() => update(review(checked, 'revise'))}><RotateCcw />Needs work</Button>
      </div>
      <form className="flex flex-col gap-2 border-t pt-4" onSubmit={event => {
        event.preventDefault()
        if (!draft.text.trim()) return
        update({ ...checked, comments: [...item.comments, { ...draft, text: draft.text.trim() }] })
        setDrafts({ ...drafts, [key]: { text: '' } })
      }}>
        <label htmlFor="projects-comment" className="flex items-center gap-2 font-heading font-medium"><MessageCircle size={16} /> Comments · {item.comments.length}</label>
        <ol ref={comments} className="flex flex-col gap-2 text-[13px] select-text">{item.comments.map((c, i) => <li className="flex gap-2 break-words whitespace-pre-wrap" key={i}>
          <span className="font-mono text-xs text-muted-foreground">{numberOf(i + 1)}</span><span className="min-w-0">{c.text}</span>
        </li>)}</ol>
        {draft.pin && <button type="button" className="flex w-fit items-center gap-1 text-xs text-muted-foreground" onClick={() => setDrafts({ ...drafts, [key]: { text: draft.text } })}><MapPin size={14} /> Pinned · Remove <X size={14} /></button>}
        <textarea ref={comment} id="projects-comment" rows={2} className="resize-y rounded-lg border border-input px-3 py-2 text-[13px]" value={draft.text} onChange={e => setDrafts({ ...drafts, [key]: { ...draft, text: e.target.value } })} placeholder={item.kind === 'Art' && !draft.pin ? 'Click the art to pin a comment…' : 'Add a comment…'} onKeyDown={e => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); e.currentTarget.form?.requestSubmit() }
        }} />
        <div className="flex justify-between gap-1">
          <Button variant="ghost" size="sm" type="button" disabled={!!draft.text.trim()} title={draft.text.trim() ? 'Post your comment first' : 'Prepare a handoff in an agent’s chat'} onClick={onHandoff}><Send />Handoff</Button>
          <Button size="sm" type="submit" disabled={!draft.text.trim()}>Comment</Button>
        </div>
      </form>
      </>}
      <div className="flex flex-wrap items-center gap-1 border-t pt-4">
        <Button variant="ghost" size="sm" aria-label={toggle} onClick={() => {
          const board = placed < 0 ? [...project.board, item.id] : project.board.filter(id => id !== item.id)
          onSave({ ...project, board })
          if (placed >= 0 && sequence === project.board && board.length) onSelect(board[Math.min(placed, board.length - 1)]!)
        }}><Film />{toggle}</Button>
        {placed >= 0 && <div className="ml-auto flex">
          <Button size="icon-sm" variant="ghost" aria-label="Move earlier" title="Move earlier" disabled={!placed} onClick={() => move(-1)}><ArrowLeft /></Button>
          <Button size="icon-sm" variant="ghost" aria-label="Move later" title="Move later" disabled={placed === project.board.length - 1} onClick={() => move(1)}><ArrowRight /></Button>
        </div>}
      </div>
      <div className="flex flex-col gap-2">
        <span className="flex items-center gap-2 font-heading font-medium"><Link2 size={16} />Linked material</span>
        {links.map(i => <div key={i.id} className="flex items-center gap-1">
          <button className="flex-1 truncate text-left text-[13px] hover:underline" onClick={() => onSelect(i.id)}>{i.title}</button>
          <Button variant="ghost" size="icon-sm" aria-label={`Unlink ${i.title}`} onClick={() => onSave({ ...project, links: project.links.filter(l => !(l.from === item.id && l.to === i.id || l.to === item.id && l.from === i.id)) })}><Unlink /></Button>
        </div>)}
        {available.length > 0 && <select className="truncate rounded-lg border border-input p-2 text-[13px]" aria-label="Link material" value="" onChange={e => onSave(addLink(project, item.id, e.target.value))}>
          <option value="">Link material…</option>{available.map(i => <option key={i.id} value={i.id}>{i.title}</option>)}
        </select>}
      </div>
    </aside>}
  </div>
}
