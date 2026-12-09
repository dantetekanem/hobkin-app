import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type RefObject } from 'react'
import { DIRECTIONS_MAX_BYTES, type DirectionsFile } from '#shared/protocol/directions.ts'
import { Button } from '@/components/ui/button.tsx'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog.tsx'
import { Kbd } from '@/components/ui/kbd.tsx'
import { hostStore, runCommand } from '@/lib/host/client.ts'
import { useHasHost } from '@/lib/host/index.ts'
import { cn } from '@/lib/utils.ts'
import { registerDirectionsEditor } from './directions-editor-window.ts'
import type { DirectionsEditorControl } from 'hobkin/src/cli/directions-editor-contract.mjs'
import { directionsCloseDecision, exactDirectionsDraft, utf8Bytes } from './directions.ts'

const count = (bytes: number) => bytes.toLocaleString('en-US')

/**
 * hobkin's directions, AGENTS.md in its home, which every agent it runs follows. The editor reads the file when it
 * opens and checks it again on save, and nothing else: no polling, and its text stays in the editor alone.
 */
export function DirectionsSection() {
  const hasHost = useHasHost()
  const [open, setOpen] = useState(false)
  // The editor answers whether a close must wait: the first close over unsaved changes only warns.
  const holdClose = useRef<() => boolean>(() => false)
  const field = useRef<HTMLTextAreaElement | null>(null)
  const tile = useRef<HTMLElement | null>(null)

  return (
    <section ref={tile} data-directions-editor-tile="" className="flex flex-col items-start gap-2">
      <h3 className="font-heading text-[16px] font-semibold">AGENTS.md</h3>
      <p className="flex-1 text-[13px] text-muted-foreground">
        Set the instructions every hobkin agent follows. Changes apply from the next message or run.
      </p>
      <Button variant="outline" data-stop="" data-tip-use="directions" disabled={!hasHost} onClick={() => setOpen(true)}>
        Edit directions
      </Button>
      {!hasHost ? <p className="text-[12px] text-muted-foreground">The host keeps the file, and it is not connected.</p> : null}
      <Dialog open={open} onOpenChange={(next) => (next || !holdClose.current()) && setOpen(next)}>
        {/* The popup's content mounts as it opens and goes once it has closed, so each opening reads the file afresh. */}
        <DialogContent data-directions-editor-panel="" initialFocus={field} className="flex max-h-[calc(100vh-4rem)] flex-col sm:max-w-[min(960px,calc(100%-4rem))]">
          <DirectionsEditor holdClose={holdClose} field={field} tile={tile} />
        </DialogContent>
      </Dialog>
    </section>
  )
}

function DirectionsEditor({ holdClose, field, tile }: { holdClose: RefObject<() => boolean>; field: RefObject<HTMLTextAreaElement | null>; tile: RefObject<HTMLElement | null> }) {
  const [binding] = useState(() => { const {home, epoch} = hostStore.getState(); return {home, epoch} })
  const sameHost = () => { const next = hostStore.getState(); return next.link === 'open' && next.home === binding.home && next.epoch === binding.epoch }
  const [file, setFile] = useState<DirectionsFile | null>(null)
  const [text, setText] = useState('')
  const [busy, setBusy] = useState<'reading' | 'saving' | null>('reading')
  const [problem, setProblem] = useState<string | null>(null)
  const [conflict, setConflict] = useState<string | null>(null)
  const [saved, setSaved] = useState(false)
  const [warned, setWarned] = useState(false)

  const editor = useRef<HTMLDivElement | null>(null)
  const invalidate = useRef<() => void>(() => {})
  const bytes = useMemo(() => utf8Bytes(text), [text])
  const dirty = file !== null && text !== file.text
  const over = bytes > DIRECTIONS_MAX_BYTES

  useLayoutEffect(() => {
    if (!editor.current || !tile.current) return
    let active = true
    const controls: DirectionsEditorControl[] = []
    if (!busy) {
      controls.push(dirty && warned ? 'discard' : 'close')
      if (dirty) controls.push('revert')
      if (dirty && warned) controls.push('stay')
      if (conflict || problem && !file) controls.push('reload')
    }
    const remove = registerDirectionsEditor(editor.current, { tile: tile.current, revision: crypto.randomUUID(), controls,
      current: () => active && sameHost(),
      warn: () => { holdClose.current() },
      stay: () => { invalidate.current(); setWarned(false) },
    })
    invalidate.current = () => { active = false; remove() }
    return invalidate.current
  })

  useLayoutEffect(() => {
    holdClose.current = () => {
      const decision = directionsCloseDecision(dirty, warned, busy !== null)
      if (decision !== 'hold') invalidate.current()
      if (decision === 'warn') setWarned(true)
      return decision !== 'close'
    }
  })
  useEffect(() => () => void (holdClose.current = () => false), [holdClose])

  const load = async () => {
    invalidate.current()
    setBusy('reading')
    setProblem(null)
    try {
      if (!sameHost()) throw Error()
      const read = await runCommand('directions.read')
      if (!sameHost()) throw Error()
      setFile(read)
      setText(read.text)
      setConflict(null)
      setSaved(false)
      setWarned(false)
    } catch {
      setProblem('Directions unavailable. Nothing has been confirmed; check this editor before retrying.')
    } finally {
      setBusy(null)
    }
  }

  useEffect(() => {
    void load()
  }, [])

  const save = async () => {
    if (!file || busy || !dirty || over || conflict) return
    invalidate.current()
    setBusy('saving')
    setProblem(null)
    try {
      if (!sameHost()) throw Error()
      const answer = await runCommand('directions.save', { text, version: file.version })
      if (!sameHost()) throw Error()
      if (answer.saved) {
        // The field is held during saving so the success baseline exactly matches the draft.
        setFile(answer.file)
        setConflict(null)
        setSaved(true)
        setWarned(false)
      } else setConflict('AGENTS.md changed since it was opened. Nothing was saved.')
    } catch {
      setConflict('Save outcome unconfirmed. Reload before saving again.')
    } finally {
      setBusy(null)
    }
  }

  const onKeyDown = (event: KeyboardEvent) => {
    if (!event.metaKey || event.shiftKey || event.altKey || event.ctrlKey || event.key.toLowerCase() !== 's') return
    event.preventDefault()
    void save()
  }

  return (
    <div ref={editor} data-directions-editor-owner="" className="flex min-h-0 flex-1 flex-col gap-3" onKeyDown={onKeyDown}>
      <DialogHeader>
        <DialogTitle className="flex items-center gap-2">
          Directions
          {dirty ? (
            <span className="inline-flex items-center gap-1.5 rounded-full bg-tone-1 px-2 py-0.5 text-[11px] font-medium text-muted-foreground">
              <span aria-hidden="true" className="size-1.5 rounded-full bg-primary" />
              Unsaved
            </span>
          ) : null}
        </DialogTitle>
        <DialogDescription className="font-mono text-[12px] [overflow-wrap:anywhere]">{file?.path ?? 'AGENTS.md'}</DialogDescription>
      </DialogHeader>
      {file && !file.exists ? (
        <p className="text-[12px] text-muted-foreground">There is no AGENTS.md yet. This is hobkin's default, which hobkin writes there the first time it reads it. A save writes yours instead.</p>
      ) : null}
      <textarea
        ref={field}
        aria-label="hobkin's directions"
        value={text}
        readOnly={!file || busy !== null}
        placeholder={busy === 'reading' ? 'Reading AGENTS.md…' : undefined}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        onChange={(event) => {
          const draft = exactDirectionsDraft(file?.text ?? '', event.currentTarget.value)
          if (draft !== text || warned || saved) invalidate.current()
          setText(draft)
          setWarned(false)
          if (saved) setSaved(false)
        }}
        className="h-[62vh] min-h-[280px] w-full resize-none rounded-xl border border-border-strong bg-tone-1 p-3 font-mono text-[12.5px] leading-[1.6] outline-offset-2 [tab-size:4] [font-variant-ligatures:none]"
      />
      {conflict ? (
        <div role="alert" className="flex flex-wrap items-center gap-3 rounded-2xl bg-surface px-4 py-3 text-[13px]">
          <span className="min-w-0 flex-1 text-bad-fg">{conflict} Reload drops your edits here, so copy them first to keep them.</span>
          <Button variant="outline" size="sm" data-directions-editor-control="reload" disabled={busy !== null} onClick={() => void load()}>
            Reload
          </Button>
        </div>
      ) : null}
      {problem ? (
        <p role="alert" className="text-[13px] leading-snug text-bad-fg">
          {problem} {!file ? <Button variant="outline" size="sm" data-directions-editor-control="reload" disabled={busy !== null} onClick={() => void load()}>Reload</Button> : null}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <p className={cn('text-[12px] tabular-nums', over ? 'text-bad-fg' : 'text-muted-foreground')}>
          {count(bytes)} of {count(DIRECTIONS_MAX_BYTES)} bytes{over ? `, ${count(bytes - DIRECTIONS_MAX_BYTES)} over what hobkin reads` : ''}
        </p>
        <p role="status" className="min-w-0 flex-1 text-[12px] text-muted-foreground">
          {warned && dirty ? 'Unsaved changes. Close again to drop them.' : saved && !dirty ? 'Saved. hobkin follows it from the next message and run.' : ''}
        </p>
        {warned && dirty ? <Button variant="outline" size="sm" onClick={() => { invalidate.current(); setWarned(false) }}>Stay</Button> : null}
        <Button
          data-directions-editor-control="revert"
          variant="ghost"
          disabled={!dirty || busy !== null}
          onClick={() => {
            invalidate.current()
            setText(file?.text ?? '')
            setWarned(false)
          }}
        >
          Revert
        </Button>
        <Button disabled={!dirty || over || busy !== null || conflict !== null} onClick={() => void save()}>
          {busy === 'saving' ? 'Saving…' : 'Save'}
          <Kbd className="bg-primary-foreground/15 text-primary-foreground">⌘S</Kbd>
        </Button>
      </div>
    </div>
  )
}
