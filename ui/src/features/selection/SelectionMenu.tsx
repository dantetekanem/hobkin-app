import { selectionComments } from '@/app/chat-window.ts'
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Check, Copy, TextQuote } from 'lucide-react'
import { focusQuoteBox } from '@/app/focus.ts'
import { holdStill, useStill } from '@/app/still.ts'
import { spring, tween } from '@/lib/motion.ts'
import { afterFramed, isFramed, onFramedSlices } from './framed.ts'
import { addQuote } from './quotes.ts'
import { selectedSlice, type Slice } from './slice.ts'

/**
 * A small menu over text the user selects anywhere in the window (_specs/094-selection-comments). Comment sends the
 * slice with the next message, as a quote, from the box it belongs to; Copy copies it. It is a toolbar, not a menu:
 * it never takes the keyboard, so the selection and the window's keys stay as they were.
 *
 * Words selected in a drawing on a canvas come from the drawing (`framed.ts`, _specs/097-canvas-selection-comments):
 * the window's own selection never shows them nor ends them, and the drawing says when they move or end.
 */

/** Space between the selection and the menu, and the margin it keeps from the window's edges. */
const GAP = 8
const EDGE = 96
/** How long Copy says it copied before the menu goes. */
const COPIED_MS = 700

const BUTTON =
  'flex h-7 items-center gap-1.5 rounded-full px-2.5 text-[12.5px] font-medium text-foreground outline-offset-1 transition-[transform,background-color] duration-[140ms] ease-out hover:bg-surface-2 active:scale-[0.97] [&_svg]:size-3.5 [&_svg]:shrink-0 [&_svg]:text-muted-foreground'

/** Where the menu sits: over the selection, or under it when the selection is at the top of the window. */
function placeOf(box: Slice['box']): { left: number; top: number; below: boolean } {
  const below = box.top < GAP + 48
  const middle = (box.left + box.right) / 2
  return { left: Math.min(Math.max(middle, EDGE), window.innerWidth - EDGE), top: below ? box.bottom + GAP : box.top - GAP, below }
}

export function SelectionMenu() {
  const [slice, setSlice] = useState<Slice | null>(null)
  const selectionId = useMemo(() => slice ? crypto.randomUUID() : null,[slice])
  const [copied, setCopied] = useState(false)
  const menu = useRef<HTMLDivElement | null>(null)
  const still = useStill()

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined
    let frame = 0
    // Read once the pointer or the keys that select let go, after the browser settled the selection.
    const read = () => {
      clearTimeout(timer)
      timer = setTimeout(() => {
        setCopied(false)
        const mine = selectedSlice(menu.current)
        setSlice((now) => mine ?? (isFramed(now) ? now : null))
      }, 10)
    }
    const onPointerDown = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) setSlice(null)
    }
    // A press on the menu itself is an action on the slice it shows, not a new selection.
    const onPointerUp = (event: PointerEvent) => {
      if (!menu.current?.contains(event.target as Node)) read()
    }
    const onKeyUp = (event: KeyboardEvent) => {
      if (event.shiftKey || event.key === 'Shift' || ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'a')) read()
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setSlice(null)
    }
    // A selection that ends goes with its menu.
    const onSelection = () => {
      const selection = document.getSelection()
      if (!selection || selection.isCollapsed) setSlice((now) => (isFramed(now) ? now : null))
    }
    // The menu follows its words as the page scrolls, and goes when they leave the window.
    const onScroll = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => setSlice((now) => {
        if (!now || isFramed(now)) return now
        const next = selectedSlice(menu.current)
        return next && next.box.bottom > 0 && next.box.top < window.innerHeight ? next : null
      }))
    }
    const stopFramed = onFramedSlices((change) => {
      if (change.kind === 'offer') setCopied(false)
      setSlice((now) => afterFramed(now, change))
    })
    const onBlur = () => setSlice(null)
    document.addEventListener('pointerup', onPointerUp)
    document.addEventListener('pointerdown', onPointerDown, true)
    document.addEventListener('keyup', onKeyUp)
    document.addEventListener('keydown', onKeyDown)
    document.addEventListener('selectionchange', onSelection)
    window.addEventListener('scroll', onScroll, true)
    window.addEventListener('resize', onScroll)
    window.addEventListener('blur', onBlur)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      stopFramed()
      document.removeEventListener('pointerup', onPointerUp)
      document.removeEventListener('pointerdown', onPointerDown, true)
      document.removeEventListener('keyup', onKeyUp)
      document.removeEventListener('keydown', onKeyDown)
      document.removeEventListener('selectionchange', onSelection)
      window.removeEventListener('scroll', onScroll, true)
      window.removeEventListener('resize', onScroll)
      window.removeEventListener('blur', onBlur)
    }
  }, [])

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setSlice(null), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  const comment = (focus = true): boolean => {
    if (!slice || !addQuote(slice.target, slice.text, slice.from)) return false
    if (isFramed(slice)) slice.release()
    else document.getSelection()?.removeAllRanges()
    setSlice(null)
    if (focus) focusQuoteBox(slice.target)
    return true
  }
  useLayoutEffect(() => {
    const node=menu.current
    if(!node||!slice||!selectionId)return
    const binding={id:selectionId,target:slice.target,add:()=>comment(false)}
    selectionComments.set(node,binding)
    return ()=>{if(selectionComments.get(node)===binding)selectionComments.delete(node)}
  })
  const copy = () => {
    if (!slice) return
    void navigator.clipboard?.writeText(slice.text).then(() => setCopied(true), () => setSlice(null))
  }

  const place = slice ? placeOf(slice.box) : null
  return createPortal(
    <AnimatePresence>
      {slice && place ? (
        <motion.div
          key="selection-menu"
          ref={menu}
          role="toolbar"
          aria-label="Selected text"
          data-part="selection-menu"
          data-chat-selection-id={selectionId ?? undefined}
          data-chat-selection-target={slice.target}
          // Pressing the menu keeps the selection: the words stay chosen until an action uses them.
          onPointerDown={(event) => event.preventDefault()}
          initial={holdStill({ opacity: 0, scale: 0.96 }, still)}
          animate={holdStill({ opacity: 1, scale: 1, transition: spring.alive }, still)}
          exit={holdStill({ opacity: 0, scale: 0.98, transition: tween.exit }, still)}
          style={{ left: place.left, top: place.top, translateX: '-50%', translateY: place.below ? '0%' : '-100%' }}
          className="fixed z-[70] flex items-center gap-0.5 rounded-full border border-border bg-popover p-1 text-popover-foreground shadow-panel"
        >
          <button type="button" data-chat-selection-comment className={BUTTON} onClick={() => comment()} title={slice.target === 'main' ? 'Quote it in your next message to hobkin' : 'Quote it in your next message to this agent'}>
            <TextQuote aria-hidden="true" />
            Comment
          </button>
          <button type="button" className={BUTTON} onClick={copy} aria-live="polite">
            {copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            {copied ? 'Copied' : 'Copy'}
          </button>
        </motion.div>
      ) : null}
    </AnimatePresence>,
    document.body,
  )
}
