import { createElement, Fragment, memo, useEffect, useRef, useState, type ReactElement, type ReactNode, type RefObject } from 'react'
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

/** Whether an element has come near the view. Once it has, it stays so. */
export function useNearView(ref: RefObject<Element | null>): boolean {
  const [near, setNear] = useState(false)
  useEffect(() => {
    const element = ref.current
    if (near || !element) return
    return whenNearView(element, () => setNear(true))
  }, [near, ref])
  return near
}

/** A reply, or the user's own message, drawn with its glosses in place. */
export const GlossedText = memo(function GlossedText({ text, glosses, role = 'assistant' }: { text: string; glosses: readonly Gloss[]; role?: ReplyRole }): ReactElement {
  const gloss = ({ children, ...props }: { children?: ReactNode; 'data-gloss'?: string }) => {
    const found = glosses[Number(props['data-gloss'])]
    return found ? createElement(GlossWord, { gloss: found }, children) : createElement(Fragment, null, children)
  }
  return drawReplyWith(text, { remarkPlugins: [remarkGlosses(glosses)], components: { gloss } }, role)
})

/**
 * A finished reply in `surface`, or the user's own message there (`role`): `MessageText`, with glosses or fixes once an
 * integration gives them.
 */
export function ReplyText({ text, surface, role = 'assistant' }: { text: string; surface: ReplySurface; role?: ReplyRole }): ReactElement {
  const box = useRef<HTMLDivElement | null>(null)
  const near = useNearView(box)
  const glosses = useGlosses(text, surface, near, role)
  return createElement('div', { ref: box, className: 'min-w-0' }, glosses ? createElement(GlossedText, { text, glosses, role }) : createElement(MessageText, { text, role }))
}
