import { createContext, createElement, Fragment, memo, useContext, useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
import type { Gloss, ReplyRole, ReplySurface } from '#shared/protocol/replies.ts'
import { whenNearView } from '../viewer/shown-file.ts'
import { useGlosses } from './dressing.ts'
import { GlossWord } from './GlossWord.tsx'
import { remarkGlosses } from './glosses.ts'
import { drawReplyWith, MessageText } from './markdown.ts'

/**
 * An agent's finished reply as the user reads it, with the glosses an integration gives it (_specs/093-reply-glosses).
 * It shows as written until they come, and stays so when none come.
 *
 * This file has no JSX so the tests can render it with Node alone.
 */

/** Whether an element has come near the view, watched only while `watch`. Once it has, it stays so. */
export function useNearView(ref: RefObject<Element | null>, watch = true): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (near || !watch || !element) return
    return whenNearView(element, () => setNear(true))
  }, [near, watch, ref])
  return near
}

/** The glosses of the reply being drawn, for the words that stand in for them. */
const Glosses = createContext<readonly Gloss[]>([])

/**
 * Where a gloss stands in a reply. One component for every reply and every draw, so a word drawn again stays the same
 * word: its card stays open and its sound plays on.
 */
function GlossSlot({ children, ...props }: { children?: ReactNode; 'data-gloss'?: string }): ReactElement {
  const found = useContext(Glosses)[Number(props['data-gloss'])]
  return found ? createElement(GlossWord, { gloss: found }, children) : createElement(Fragment, null, children)
}
const slots = { gloss: GlossSlot }

/** A reply, or the user's own message, drawn with its glosses in place. */
export const GlossedText = memo(function GlossedText({ text, glosses, role = 'assistant' }: { text: string; glosses: readonly Gloss[]; role?: ReplyRole }): ReactElement {
  return createElement(Glosses.Provider, { value: glosses }, drawReplyWith(text, { remarkPlugins: [remarkGlosses(glosses)], components: slots }, role))
})

/**
 * A finished reply in `surface`, or the user's own message there (`role`): `MessageText`, with glosses or fixes once an
 * integration gives them. Only the conversation's newest words `ask`; older words show what they were told before.
 */
export function ReplyText({ text, surface, role = 'assistant', ask = false }: { text: string; surface: ReplySurface; role?: ReplyRole; ask?: boolean }): ReactElement {
  const box = useRef<HTMLDivElement | null>(null)
  const near = useNearView(box, ask)
  const glosses = useGlosses(text, surface, near && ask, role)
  return createElement('div', { ref: box, className: 'min-w-0' }, glosses ? createElement(GlossedText, { text, glosses, role }) : createElement(MessageText, { text, role }))
}
