import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import type { PopoverRootActions } from '@base-ui/react/popover'
import { LoaderCircle, Play, Square } from 'lucide-react'
import type { Gloss } from '#shared/protocol/replies.ts'
import { Button } from '@/components/ui/button.tsx'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover.tsx'
import { cn } from '@/lib/utils.ts'
import { playGloss, shouldResistGlossClose, soundKey, soundPhase, stopPlaying, subscribePlayback, type Sound } from './gloss-playback.ts'
import { lockCardAnchor, resolveCardAnchor, type LockedCardAnchor } from './glosses.ts'

/**
 * Words an integration shows in place of the agent's (_specs/093-reply-glosses). They read as part of the reply, with
 * a dotted line under them. A hover or focus opens a card with the words as the agent wrote them and, when the
 * integration speaks, Play. A fix is the user's own words with a wavy line under them, and its card gives the better
 * words, why, and Play for the better words.
 */

/** How long the pointer rests before the card opens, and how long it stays after the pointer leaves. */
const OPEN_MS = 220
const CLOSE_MS = 260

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

function preventBaseUI(event: object): void {
  const baseEvent = event as { preventBaseUIHandler?: () => void }
  baseEvent.preventBaseUIHandler?.()
}

export function GlossWord({ gloss, children }: { gloss: Gloss; children?: ReactNode }) {
  const key = soundKey(gloss)
  const sound = useSyncExternalStore(
    subscribePlayback,
    () => soundPhase(key),
    () => 'still' as Sound,
  )
  const [open, setOpen] = useState(false)
  const [why, setWhy] = useState<string | null>(null)
  const openRef = useRef(false)
  const whyRef = useRef<string | null>(null)
  whyRef.current = why
  const hovering = useRef({ trigger: false, content: false })
  const resistedHoverClose = useRef(false)
  const closeAfterSound = useRef<ReturnType<typeof setTimeout> | null>(null)
  const actions = useRef<PopoverRootActions | null>(null)

  const clearScheduledClose = useCallback(() => {
    if (closeAfterSound.current !== null) {
      clearTimeout(closeAfterSound.current)
      closeAfterSound.current = null
    }
  }, [])

  // The card opens over the line the pointer rests on, at the pointer, and stays locked to that line if the page scrolls
  // or resizes while it is open. The trigger draws as a span, so it is held through a callback ref.
  const words = useRef<HTMLElement | null>(null)
  const hold = useCallback((node: HTMLElement | null) => {
    words.current = node
  }, [])
  const pointer = useRef<{ x: number; y: number } | null>(null)
  const locked = useRef<LockedCardAnchor | null>(null)
  const follow = (event: { clientX: number; clientY: number }) => {
    if (!openRef.current) pointer.current = { x: event.clientX, y: event.clientY }
  }
  const anchor = useMemo(() => ({
    get contextElement() {
      return words.current ?? undefined
    },
    getBoundingClientRect() {
      const lines = words.current ? [...words.current.getClientRects()] : []
      const box = resolveCardAnchor(lines, locked.current, pointer.current)
      return box ? new DOMRect(box.x, box.y, box.width, box.height) : (words.current?.getBoundingClientRect() ?? new DOMRect())
    },
  }), [])

  // If a hover-close was resisted while sound loaded or played and the pointer is still outside once it ends, close cleanly.
  useEffect(() => {
    clearScheduledClose()
    if (!open || sound !== 'still' || why !== null || !resistedHoverClose.current) return
    if (hovering.current.trigger || hovering.current.content) return
    closeAfterSound.current = setTimeout(() => {
      closeAfterSound.current = null
      if (!resistedHoverClose.current || hovering.current.trigger || hovering.current.content) return
      if (soundPhase(key) !== 'still' || whyRef.current !== null) return
      if (actions.current) {
        actions.current.close()
        return
      }
      openRef.current = false
      locked.current = null
      pointer.current = null
      resistedHoverClose.current = false
      hovering.current.content = false
      setOpen(false)
    }, CLOSE_MS)
    return clearScheduledClose
  }, [clearScheduledClose, key, open, sound, why])

  const press = () => {
    if (soundPhase(key) !== 'still') {
      stopPlaying()
      return
    }
    setWhy(null)
    whyRef.current = null
    void playGloss(gloss).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      whyRef.current = message
      setWhy(message)
    })
  }
  const language = languageName(gloss.lang)
  const fix = gloss.kind === 'fix'
  const playInline = !fix && gloss.say
  const play = gloss.say ? (
    <Button
      size="sm"
      variant="secondary"
      onClick={press}
      aria-label={sound === 'still' ? `Play ${gloss.shown}` : `Stop ${gloss.shown}`}
      className="min-w-[4.75rem]"
    >
      {sound === 'loading' ? <LoaderCircle className="animate-spin" aria-hidden="true" /> : sound === 'playing' ? <Square aria-hidden="true" /> : <Play aria-hidden="true" />}
      {sound === 'still' ? 'Play' : 'Stop'}
    </Button>
  ) : null
  return (
    <Popover
      open={open}
      actionsRef={actions}
      onOpenChange={(next, details) => {
        if (!next) {
          const reason = details?.reason
          if (
            shouldResistGlossClose(reason, {
              sound: soundPhase(key),
              hasError: whyRef.current !== null,
              playInline,
              hovered: hovering.current.trigger || hovering.current.content,
            })
          ) {
            details?.cancel?.()
            if (reason === 'trigger-hover') resistedHoverClose.current = true
            return
          }
          clearScheduledClose()
          openRef.current = false
          locked.current = null
          // A card opened from the keyboard opens over the words' first line.
          pointer.current = null
          resistedHoverClose.current = false
          hovering.current.content = false
          whyRef.current = null
          setWhy(null)
          setOpen(false)
          return
        }
        clearScheduledClose()
        resistedHoverClose.current = false
        if (!openRef.current) {
          const lines = words.current ? [...words.current.getClientRects()] : []
          locked.current = lockCardAnchor(lines, pointer.current)
        }
        openRef.current = true
        setOpen(true)
      }}
    >
      <PopoverTrigger
        ref={hold}
        onPointerEnter={(event) => {
          hovering.current.trigger = true
          resistedHoverClose.current = false
          clearScheduledClose()
          follow(event)
        }}
        onPointerMove={follow}
        onPointerLeave={() => {
          hovering.current.trigger = false
        }}
        onClick={(event) => {
          // Selecting a phrase to copy is not a request to hear it or toggle its card.
          if (event.detail && event.currentTarget.ownerDocument?.getSelection?.()?.isCollapsed === false) {
            preventBaseUI(event)
            return
          }
          if (!playInline) return
          // Pointer clicks play/stop directly without closing an open card or pinning a closed one open; keyboard
          // activation on an open card also replays/stops without closing it.
          if (event.detail !== 0 || openRef.current) preventBaseUI(event)
          press()
        }}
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
        data-sound={sound}
        aria-label={fix ? `${gloss.text}, better: ${gloss.shown}` : `${gloss.shown}, for ${gloss.note}`}
        className={cn(
          playInline ? 'cursor-pointer' : 'cursor-help',
          'rounded-[3px] underline decoration-[1.5px] underline-offset-[3px] outline-offset-1 transition-colors duration-[160ms] ease-[ease] hover:bg-surface-2 focus-visible:outline data-[popup-open]:bg-surface-2 data-[sound=loading]:bg-surface-2 data-[sound=playing]:bg-surface-2',
          fix ? 'decoration-warn-fg decoration-wavy' : 'decoration-primary/70 decoration-dotted',
        )}
      >
        {children}
      </PopoverTrigger>
      <PopoverContent
        anchor={anchor}
        side="top"
        sideOffset={6}
        initialFocus={false}
        finalFocus={false}
        onPointerEnter={() => {
          hovering.current.content = true
          resistedHoverClose.current = false
          clearScheduledClose()
        }}
        onPointerLeave={() => {
          hovering.current.content = false
        }}
        // Bridge the 6px offset between the words and the card so moving slowly to Play never hits dead air.
        className="relative w-auto max-w-80 gap-2 p-3 before:absolute before:inset-x-0 before:content-[''] data-[side=top]:before:-bottom-2 data-[side=top]:before:h-2 data-[side=bottom]:before:-top-2 data-[side=bottom]:before:h-2"
      >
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
