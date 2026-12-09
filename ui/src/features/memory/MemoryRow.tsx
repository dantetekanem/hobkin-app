import { Ellipsis, Lock } from 'lucide-react'
import { Fragment, memo, useEffect, useId, useMemo, useRef, type ReactNode } from 'react'
import { nativeEllipsis, nativeItem, nativePopup } from '@/app/NativeSecondaryMenu.tsx'
import type { MemoryEntry } from '#shared/protocol/memory.ts'
import { Button } from '@/components/ui/button.tsx'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu.tsx'
import { cn } from '@/lib/utils.ts'
import { memoryControlReceipt } from '@/app/memory-window-drive.ts'
import { fromWords, linksIn, nameWords, saidWords, textParts, untilWords, type WordsAt } from './groups.ts'
import { LinkPress } from './LinkPress.tsx'
import { MemoryEditor } from './MemoryEditor.tsx'
import { useTipOccasion } from '../discovery/local-occasions.ts'
import { changedMeanwhile, draftOf, type Forgotten, type MemoryDraft } from './store.ts'
import { memoryActions, memoryStore, useMemory } from './use-memories.ts'

const sameDraft = (a: MemoryDraft, b: MemoryDraft) => a.description === b.description && a.kind === b.kind && a.until === b.until && a.private === b.private && a.text === b.text

const goToMemory = (name: string) => memoryStore.seekMemory(name)

function copyControlReceipt(name: string, version: string | undefined, change: string | undefined) {
  const receipt = memoryControlReceipt(name, version, change)
  if (receipt) void navigator.clipboard?.writeText(receipt)
}

/** The text with each `[[name]]` as a press that goes to that memory. */
function TextWithLinks({ text }: { text: string }) {
  return (
    <>
      {textParts(text).map((part, index) =>
        'link' in part ? (
          <LinkPress key={index} onPress={() => goToMemory(part.link)} label={`Go to the memory ${nameWords(part.link)}`}>
            {nameWords(part.link)}
          </LinkPress>
        ) : (
          <span key={index}>{part.text}</span>
        ),
      )}
    </>
  )
}

type RowMode = 'shown' | 'editing' | 'forgotten'

/** Where the keyboard lands in a row as it turns into each of its modes. */
const FOCUS_IN: Record<RowMode, string> = {
  shown: '[data-row-edit]',
  editing: '[data-first-field]',
  forgotten: '[data-row-undo]',
}

export interface MemoryRowProps {
  memory: MemoryEntry
  /** Forgotten on this page: the row is one line with Undo. */
  forgotten?: Forgotten
  /** Its day has passed. */
  past: boolean
  at: WordsAt
}

/**
 * One memory: its description, the text under it, where it came from and when, its links, Edit, and a small menu with
 * Forget, Make private or Share with every agent, and Copy name. One another session handed over and nobody has kept
 * says so, and offers Keep beside Edit. Editing happens in the row, which keeps its place in the list until Save; if
 * the memory changes meanwhile, the row shows what it says now under the draft. Forgotten, it is one line with Undo, in
 * the same place. It draws again only when its own memory, draft, refusal or command changes, so a key typed in one row
 * draws no other.
 */
export const MemoryRow = memo(function MemoryRow({ memory, forgotten, past, at }: MemoryRowProps) {
  const { name } = memory
  const draft = useMemory((state) => state.drafts[name])
  const moved = useMemory((state) => changedMeanwhile(state, memory))
  const busy = useMemory((state) => state.busy[name] === true)
  const refused = useMemory((state) => state.refused[name] ?? null)
  const saved = useMemory((state) => state.saved[name])
  const root = useRef<HTMLElement | null>(null)
  const mode: RowMode = forgotten ? 'forgotten' : draft ? 'editing' : 'shown'
  const shownMode = useRef(mode)
  const editable = mode === 'shown' && !busy && name
  useTipOccasion('memory', editable)
  useTipOccasion('expiry', editable)

  // The keyboard follows the row as it changes: into the editor, back to Edit, onto Undo.
  useEffect(() => {
    if (shownMode.current === mode) return
    shownMode.current = mode

    const active = document.activeElement
    const keyboardWasHere = root.current?.contains(active) || active === document.body
    // Opening the editor always takes the keyboard. The other changes keep it only when it was in the row.
    if (mode !== 'editing' && !keyboardWasHere) return
    root.current?.querySelector<HTMLElement>(FOCUS_IN[mode])?.focus({ preventScroll: true })
  }, [mode])

  const description = memory.description || name

  if (forgotten) {
    return (
      <article ref={root} data-memory={name} data-memory-private={memory.private === true} data-memory-version={memory.private ? undefined : memory.version} data-memory-change={memory.private ? undefined : forgotten.change} tabIndex={-1} aria-label={`Forgot ${description}`} className="flex min-h-12 items-center gap-3 rounded-[22px] border border-dashed border-border-strong/40 px-4 py-2 outline-offset-2 focus:outline-2 focus:outline-ring">
        <p className="min-w-0 flex-1 truncate text-[13px] text-muted-foreground">
          Forgot <span className="text-foreground">“{description}”</span>
        </p>
        {forgotten.refused ? <p className="max-w-[45%] shrink truncate text-[12.5px] text-bad-fg" title={forgotten.refused}>{forgotten.refused}</p> : null}
        {!memory.private ? <Button variant="ghost" size="sm" disabled={busy} onClick={() => copyControlReceipt(name, memory.version, forgotten.change)}>Copy control receipt</Button> : null}
        <Button variant="outline" size="sm" data-key-stop="" data-row-undo="" disabled={busy} onClick={() => void memoryActions.undoForget(name, forgotten.change)}>
          Undo
        </Button>
      </article>
    )
  }

  if (draft) {
    return (
      <article ref={root} data-memory={name} data-memory-private={memory.private === true || draft.private} data-memory-version={memory.private || draft.private ? undefined : memory.version} data-memory-change={memory.private || draft.private ? undefined : saved} aria-label={`Editing ${description}`} className="rounded-[22px] bg-background p-4 ring-1 ring-border-strong/50">
        <MemoryEditor
          label={description}
          draft={draft}
          dirty={!sameDraft(draft, draftOf(memory))}
          busy={busy}
          refused={refused}
          onChange={(patch) => memoryStore.change(name, patch)}
          onSave={() => void memoryActions.save(name)}
          onCancel={() => memoryStore.cancel(name)}
        />
        {/* Under the editor, so Save and Cancel stay where they are when it shows. */}
        {moved ? <ItSaysNow memory={memory} at={at} /> : null}
      </article>
    )
  }

  const from = fromWords(memory, at)
  const until = memory.until ? untilWords(memory.until, at.now) : null
  // The links its text already shows in place are not listed again under it.
  const linkedInText = new Set(memory.text ? linksIn(memory.text) : [])
  const moreLinks = (memory.links ?? []).filter((link) => !linkedInText.has(link))
  const said = saidWords(memory)
  const unkept = memory.unconfirmed === true

  return (
    <article ref={root} data-memory={name} data-memory-private={memory.private === true} data-memory-version={memory.private ? undefined : memory.version} data-memory-change={memory.private ? undefined : saved} tabIndex={-1} aria-label={description} className="flex flex-col gap-2 rounded-[22px] bg-background p-4 outline-offset-2 focus:outline-2 focus:outline-ring">
      <header className="flex items-start gap-3">
        <h4 className={cn('min-w-0 flex-1 pt-1 text-[15px] leading-snug font-semibold tracking-[-0.01em] text-pretty break-words', past && 'text-muted-foreground')}>{description}</h4>
        {/* Right-aligned, with Keep first: when Keep goes, Edit and the menu stay where they are. */}
        <div className="flex shrink-0 items-center gap-1">
          {unkept ? (
            <Button size="sm" data-key-stop="" data-memory-keep="" disabled={busy} onClick={() => void memoryActions.keep(name, memory.version)} aria-label={`Keep ${description}, so every agent may read it`}>
              Keep
            </Button>
          ) : null}
          <Button variant="outline" size="sm" data-key-stop="" data-tip-use="memory" data-row-edit="" disabled={busy} onClick={() => memoryStore.edit(name, memory.version)} aria-label={`Edit ${description}`}>
            Edit
          </Button>
          <RowMenu name={name} description={description} isPrivate={memory.private === true} busy={busy} version={memory.version} change={saved} eligible={!memory.unconfirmed && !past} />
        </div>
      </header>
      {memory.text ? (
        <p className="text-[13.5px] leading-relaxed whitespace-pre-line break-words text-muted-foreground">
          <TextWithLinks text={memory.text} />
        </p>
      ) : null}
      {said ? (
        <p className="text-[12.5px] leading-snug break-words text-muted-foreground">
          You said: <q className="text-foreground/80">{said}</q>
        </p>
      ) : null}
      {moreLinks.length > 0 ? (
        <p className="flex flex-wrap gap-x-2 text-[12.5px] text-muted-foreground">
          Linked:
          {moreLinks.map((link) => (
            <LinkPress key={link} onPress={() => goToMemory(link)} label={`Go to the memory ${nameWords(link)}`}>
              {nameWords(link)}
            </LinkPress>
          ))}
        </p>
      ) : null}
      <MetaLine
        parts={[
          from,
          unkept ? 'not kept yet: no run reads it' : null,
          until ? (past ? `${until}, now past` : until) : null,
          memory.private ? (
            <span className="inline-flex items-baseline gap-1">
              <Lock aria-hidden="true" className="size-3 translate-y-[1px] self-center" />
              Private
            </span>
          ) : null,
          saved ? (
            <span data-memory-undo=""><LinkPress onPress={() => void memoryActions.undoSave(name, saved)} label={`Undo your change to ${description}`}>
              Undo your change
            </LinkPress></span>
          ) : null,
        ]}
      />
      {refused ? (
        <p role="alert" className="text-[12.5px] leading-snug break-words text-bad-fg">
          {refused}
        </p>
      ) : null}
    </article>
  )
})

/** What a memory says now, after it changed while its row was open: under the draft, which Save puts in its place. */
function ItSaysNow({ memory, at }: { memory: MemoryEntry; at: WordsAt }) {
  const from = fromWords(memory, at)
  return (
    <section aria-label="What it says now" className="mt-3 flex flex-col gap-1.5 rounded-2xl bg-surface px-4 py-3">
      <p role="status" className="text-[12.5px] leading-snug text-foreground">
        It changed while you were editing it. This is what it says now. Cancel this draft and open the current version before saving another change.
      </p>
      <p className="text-[14px] leading-snug font-semibold break-words">{memory.description || memory.name}</p>
      {memory.text ? <p className="text-[13px] leading-relaxed whitespace-pre-line break-words text-muted-foreground">{memory.text}</p> : null}
      {from ? <p className="text-[12px] text-muted-foreground">{from}</p> : null}
    </section>
  )
}

/** Where a memory came from, whether it is kept, the day it holds until, private, and Undo after a save, with a dot between. */
function MetaLine({ parts }: { parts: readonly ReactNode[] }) {
  const shown = parts.filter((part) => part !== null && part !== undefined && part !== '')
  if (shown.length === 0) return null
  return (
    <p className="text-[12px] leading-relaxed text-muted-foreground">
      {shown.map((part, index) => (
        <Fragment key={index}>
          {index > 0 ? <span aria-hidden="true"> · </span> : null}
          {part}
        </Fragment>
      ))}
    </p>
  )
}

/** Forget, Make private or Share with every agent, and Copy name: a popover, the one thing that may cover the list. */
function RowMenu({ name, description, isPrivate, busy, version, change, eligible }: { name: string; description: string; isPrivate: boolean; busy: boolean; version?: string; change?: string; eligible: boolean }) {
  const mount = useId()
  // A context reference changes with the row version or undo instance but carries neither fingerprint.
  const instance = useMemo(() => crypto.randomUUID(), [name, version, change, isPrivate])
  const enrolled = eligible && !isPrivate && !busy && Boolean(version)
  const item = (key: string, label: string) => enrolled ? nativeItem(key, label, 'handoff') : {}
  return (
    <DropdownMenu>
      <DropdownMenuTrigger render={<Button {...(enrolled ? nativeEllipsis(mount, 'More for the selected memory', instance) : {})} variant="ghost" size="icon-sm" data-key-stop="" data-memory-more="" disabled={busy} aria-label={`More for ${description}`} />}>
        <Ellipsis aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent {...(enrolled ? nativePopup(mount) : {})} data-memory-menu={isPrivate ? undefined : ""} align="end" className="w-auto min-w-52">
        <DropdownMenuItem {...item('make-private', 'Make private')} data-memory-make-private={isPrivate ? undefined : ""} onClick={() => void memoryActions.setPrivate(name, !isPrivate, version)}>{isPrivate ? 'Share with every agent' : 'Make private'}</DropdownMenuItem>
        <DropdownMenuItem {...item('copy-name', 'Copy name')} data-memory-copy-name={isPrivate ? undefined : ""} onClick={() => void navigator.clipboard?.writeText(name)}>Copy name</DropdownMenuItem>
        {!isPrivate ? <DropdownMenuItem {...item('receipt', 'Copy control receipt')} onClick={() => copyControlReceipt(name, version, change)}>Copy control receipt</DropdownMenuItem> : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem {...item('forget', 'Forget')} data-memory-forget={isPrivate ? undefined : ""} variant="destructive" onClick={() => void memoryActions.forget(name, version)}>
          Forget
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
