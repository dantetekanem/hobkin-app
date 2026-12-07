import { useCallback, useMemo, useRef, useState, type ReactNode } from 'react'
import { LoaderCircle, Play, Square } from 'lucide-react'
import type { Gloss } from '#shared/protocol/replies.ts'
import { Button } from '@/components/ui/button.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx'
import { runCommand } from '@/lib/host/client.ts'
import { cn } from '@/lib/utils.ts'
import { cardAnchor } from './glosses.ts'

/**
 * Words an integration shows in place of the agent's (_specs/093-reply-glosses). They read as part of the reply, with
 * a dotted line under them. A hover or focus opens a card with the words as the agent wrote them and, when the
 * integration speaks, Play. A fix is the user's own words with a wavy line under them, and its card gives the better
 * words, why, and Play for the better words.
 */

/** How long the pointer rests before the card opens, and how long it stays after the pointer leaves. */
const OPEN_MS = 220
const CLOSE_MS = 160
/** How many spoken glosses are kept, so Play again is at once. */
const KEPT_SOUNDS = 40

const sounds = new Map<string, ArrayBuffer>()
let playing: { context: AudioContext; done: () => void } | null = null

/** Stops what plays, if anything. */
function stopPlaying(): void {
  const current = playing
  playing = null
  if (!current) return
  current.done()
  if (current.context.state !== 'closed') void current.context.close().catch(() => {})
}

/** A gloss's words as audio bytes: asked once from the integration that gave the gloss, then kept. */
async function soundOf(gloss: Gloss): Promise<ArrayBuffer> {
  const key = `${gloss.by}\u0000${gloss.lang ?? ''}\u0000${gloss.shown}`
  const kept = sounds.get(key)
  if (kept) return kept
  const { audio } = await runCommand('replies.say', { by: gloss.by, text: gloss.shown, ...(gloss.lang ? { lang: gloss.lang } : {}) })
  const bytes = Uint8Array.from(atob(audio), (letter) => letter.charCodeAt(0)).buffer
  sounds.set(key, bytes)
  for (const oldest of sounds.keys()) {
    if (sounds.size <= KEPT_SOUNDS) break
    sounds.delete(oldest)
  }
  return bytes
}

/**
 * Plays a gloss's words, stopping anything that played. Decoded here rather than given to an `<audio>`, because the
 * window plays media only from itself. `done` hears the end, a stop, or a failure. The sound is the page's, not the
 * word's: a word drawn again, or scrolled out of a long page, while its sound loads or plays still lets it finish.
 */
async function playGloss(gloss: Gloss, done: () => void): Promise<void> {
  stopPlaying()
  const context = new AudioContext()
  const current = { context, done }
  playing = current
  try {
    await context.resume()
    const bytes = await soundOf(gloss)
    if (playing !== current) return
    // Decoding takes the bytes it is given, so it gets a copy and the kept sound stays whole.
    const decoded = await context.decodeAudioData(bytes.slice(0))
    if (playing !== current) return
    const source = context.createBufferSource()
    source.buffer = decoded
    source.connect(context.destination)
    source.onended = () => {
      if (playing === current) stopPlaying()
    }
    source.start()
  } catch (error) {
    // Stopped or replaced on the way: nothing to say about it.
    if (playing !== current) return
    stopPlaying()
    throw error
  }
}

const languages = typeof Intl.DisplayNames === 'function' ? new Intl.DisplayNames(['en'], { type: 'language' }) : null

/** A language tag in words, such as Canadian French for `fr-CA`. */
function languageName(tag: string | null): string | null {
  if (!tag) return null
  try {
    return languages?.of(tag) ?? tag
  } catch {
    return tag
  }
}

type Sound = 'still' | 'loading' | 'playing'

export function GlossWord({ gloss, children }: { gloss: Gloss; children?: ReactNode }) {
  const [sound, setSound] = useState<Sound>('still')
  const [why, setWhy] = useState<string | null>(null)
  // What hears this word's sound end. The same function for the word's whole life, so it knows its own sound.
  const settle = useRef(() => setSound('still')).current
  // The card opens over the line the pointer rests on, at the pointer: where it was when the card opened, so the card
  // stays put while the pointer moves to it.
  // The trigger draws as a span, so it is held through a function rather than a button's ref.
  const words = useRef<HTMLElement | null>(null)
  const hold = useCallback((node: HTMLElement | null) => {
    words.current = node
  }, [])
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const open = useRef(false)
  const follow = (event: { clientX: number; clientY: number }) => {
    if (!open.current) pointer.current = { x: event.clientX, y: event.clientY }
  }
  const anchor = useMemo(() => ({
    get contextElement() {
      return words.current ?? undefined
    },
    getBoundingClientRect() {
      const box = cardAnchor(words.current ? [...words.current.getClientRects()] : [], pointer.current)
      return box ? new DOMRect(box.x, box.y, box.width, box.height) : (words.current?.getBoundingClientRect() ?? new DOMRect())
    },
  }), [])
  const press = () => {
    if (sound !== 'still') {
      stopPlaying()
      return
    }
    setWhy(null)
    setSound('loading')
    playGloss(gloss, settle).then(
      () => setSound((now) => (now === 'loading' ? 'playing' : now)),
      (error: unknown) => {
        setSound('still')
        setWhy(error instanceof Error ? error.message : String(error))
      },
    )
  }
  const language = languageName(gloss.lang)
  const fix = gloss.kind === 'fix'
  const playInline = !fix && gloss.say
  const play = gloss.say ? (
    <Button size="sm" variant="secondary" onClick={press} aria-label={sound === 'still' ? `Play ${gloss.shown}` : `Stop ${gloss.shown}`}>
      {sound === 'loading' ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : sound === 'playing' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
      {sound === 'still' ? 'Play' : 'Stop'}
    </Button>
  ) : null
  return (
    <Popover onOpenChange={(next) => {
      open.current = next
      // A card opened from the keyboard opens over the words' first line.
      if (!next) pointer.current = null
    }}>
      <PopoverTrigger
        ref={hold}
        onPointerEnter={follow}
        onPointerMove={follow}
        onClick={playInline ? (event) => {
          // Selecting a phrase to copy is not a request to hear it.
          if (event.detail && event.currentTarget.ownerDocument.getSelection()?.isCollapsed === false) return
          press()
        } : undefined}
        aria-description={playInline ? (sound === 'still' ? 'Play pronunciation' : 'Stop pronunciation') : undefined}
        openOnHover
        delay={OPEN_MS}
        closeDelay={CLOSE_MS}
        nativeButton={false}
        render={<span />}
        // A fix keeps the user's words, in whatever language they wrote them; a gloss draws the integration's.
        lang={fix ? undefined : (gloss.lang ?? undefined)}
        data-part="gloss"
        data-kind={gloss.kind}
        aria-label={fix ? `${gloss.text}, better: ${gloss.shown}` : `${gloss.shown}, for ${gloss.note}`}
        className={cn(
          playInline ? 'cursor-pointer' : 'cursor-help',
          'rounded-[3px] underline decoration-[1.5px] underline-offset-[3px] outline-offset-1 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 focus-visible:outline data-[popup-open]:bg-surface-2',
          fix ? 'decoration-warn-fg decoration-wavy' : 'decoration-primary/70 decoration-dotted',
        )}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent anchor={anchor} side="top" sideOffset={6} initialFocus={false} finalFocus={false} className="w-auto max-w-80 gap-2 p-3">
        {fix ? (
          <>
            <p className="eyebrow">{`Correction · ${gloss.from}`}</p>
            <p lang={gloss.lang ?? undefined} className="text-[14px] leading-snug font-medium text-foreground">{gloss.shown}</p>
            {gloss.note ? <p className="text-[13px] leading-snug text-muted-foreground">{gloss.note}</p> : null}
            {play ? <div className="flex items-center gap-2">{play}</div> : null}
          </>
        ) : (
          <>
            <p className="eyebrow">{language ? `${language} · ${gloss.from}` : gloss.from}</p>
            <p className="text-[14px] leading-snug text-foreground">{gloss.note}</p>
            {play ? (
              <div className="flex items-center gap-2">
                {play}
                <span lang={gloss.lang ?? undefined} className="text-[13px] text-muted-foreground">{gloss.shown}</span>
              </div>
            ) : null}
          </>
        )}
        {why ? <p role="status" className="max-w-72 text-[12px] leading-snug text-muted-foreground">{why}</p> : null}
      </PopoverContent>
    </Popover>
  )
}
