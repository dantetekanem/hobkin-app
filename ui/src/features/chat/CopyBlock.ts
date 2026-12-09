import { PetPreview } from '../../avatar/PetPreview.tsx'
import { Check, ChevronRight, Copy } from 'lucide-react'
import { GRAMMARS, languageOf } from '../review/code/languages.ts'
import { tokenStyle } from '../review/code/tokens.ts'
import { useHighlighted } from '../review/code/use-highlighted.ts'
import { cloneElement, createContext, createElement, Fragment, isValidElement, useContext, useEffect, useState, type ComponentProps, type ReactElement, type ReactNode } from 'react'

/**
 * A fenced block with a Copy button at its top. A fence whose info string is `copy` is a draft to send elsewhere
 * (an email, a message): it draws as readable text. Any other fence draws as code. This file has no JSX so the tests
 * can render it with Node alone.
 */

/** Only agent replies can offer to install a drawing; files and user messages stay ordinary Markdown. */
export const AgentReply = createContext(false)

/** How long the button says it copied. */
const COPIED_MS = 1600

const COPY_BUTTON =
  'grid size-6 place-items-center rounded-full text-muted-foreground outline-offset-1 transition-[transform,background-color,color,opacity] duration-[140ms] ease-out hover:bg-surface-2 hover:text-foreground active:scale-[0.97]'

/** The text under a node, through the spans that mark what just arrived in a reply being written. */
function textOf(node: ReactNode): string {
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join('')
  return isValidElement<{ children?: ReactNode }>(node) ? textOf(node.props.children) : ''
}

/** What a fence holds: whether it is a `copy` block, and its raw text without the newline that closes it. */
export function fenceOf(child: ReactNode): { copy: boolean; text: string } {
  if (!isValidElement<{ className?: string; children?: ReactNode }>(child)) return { copy: false, text: '' }
  const { className = '', children } = child.props
  return { copy: /(^|\s)language-copy(\s|$)/.test(className), text: textOf(children).replace(/\n$/, '') }
}

/**
 * The button: its icon swaps and its size stays. It copies the text as it is when pressed, so a block still arriving
 * copies what has come. A reply's own button takes classes for where it sits and when it shows.
 */
export function CopyButton({ text, className }: { text: string; className?: string }): ReactElement {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), COPIED_MS)
    return () => clearTimeout(timer)
  }, [copied])

  return createElement(
    'button',
    {
      type: 'button',
      'data-chat-copy': '',
      'aria-label': copied ? 'Copied' : 'Copy',
      title: copied ? 'Copied' : 'Copy',
      onClick: () => void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => {}),
      className: className ? `${COPY_BUTTON} ${className}` : COPY_BUTTON,
    },
    createElement(copied ? Check : Copy, { className: 'size-3.5', 'aria-hidden': true }),
  )
}

const BOX = 'mb-3 w-full min-w-0 max-w-full rounded-xl pb-3 last:mb-0'
const BODY = 'max-h-[10lh] overflow-y-auto px-3 whitespace-pre-wrap [overflow-wrap:anywhere]'
const HEADER = 'flex h-7 items-center justify-end pr-1 pt-1'

/** Show the original Markdown until its colors arrive. Diff lines use the app's addition and deletion colors. */
function FenceCode({ text, child }: { text: string; child: ReactElement<{ className?: string; children?: ReactNode }> }) {
  const tag = child.props.className?.match(/(?:^|\s)language-(\S+)/)?.[1]?.toLowerCase() ?? ''
  const diff = tag === 'diff' || tag === 'patch'
  const language = Object.hasOwn(GRAMMARS, tag) ? tag : languageOf(`fence.${tag}`)
  const known = typeof language === 'string' && Object.hasOwn(GRAMMARS, language) ? language : null
  const colored = useHighlighted(known ? text : null, known)
  if (!diff && !colored.lines.length) return child
  const lines = text.split('\n').map((line, i) => {
    const content = diff
      ? createElement('span', { className: line.startsWith('+') ? 'text-ok-fg' : line.startsWith('-') ? 'text-bad-fg' : undefined }, line)
      : colored.lines[i]?.map(([token, style], j) => createElement('span', {
        key: j, className: 'text-[color:var(--tl)] dark:text-[color:var(--td)]', style: tokenStyle(colored.styles[style]!),
      }, token)) ?? line
    return createElement(Fragment, { key: i }, content, '\n')
  })
  return cloneElement(child, {}, lines)
}

/** The code header shows the language and line count as the reply grows. */
function codeAbout(className: string | undefined, text: string): string | null {
  const language = /(?:^|\s)language-(\S+)/.exec(className ?? '')?.[1]
  const lines = text ? text.split('\n').length : 0
  const parts = [language, lines ? `${lines} ${lines === 1 ? 'line' : 'lines'}` : null].filter(Boolean)
  return parts.length ? `· ${parts.join(' · ')}` : null
}

/** The `pre` of Markdown: a `copy` fence as text in a quiet box, any other fence as code, each with the Copy button above its text. */
export function Fence({ node: _node, children, className, ...props }: ComponentProps<'pre'> & { node?: unknown }): ReactElement | null {
  const inReply = useContext(AgentReply)
  const [open, setOpen] = useState(true)
  const child = Array.isArray(children) ? children[0] : children
  const { copy, text } = fenceOf(child)
  if (inReply && isValidElement<{ className?: string }>(child)) {
    const classes = child.props.className?.split(/\s+/)
    if (classes?.includes('language-hobkin-project')) return null
    if (classes?.includes('language-hobkin-pet')) return createElement(PetPreview, { text })
  }
  if (copy) {
    return createElement(
      'div',
      { className: `${BOX} bg-surface-2 text-[14px] leading-[1.6]` },
      createElement('div', { className: HEADER }, createElement(CopyButton, { text })),
      createElement('div', { className: BODY }, text),
    )
  }
  const about = inReply ? codeAbout(isValidElement<{ className?: string }>(child) ? child.props.className : undefined, text) : null
  return createElement(
    'div',
    { className: `${BOX} ${inReply && !open ? 'pb-1' : ''} bg-code-bg text-code-text` },
    createElement('div', { className: HEADER },
      inReply ? createElement('button', {
        type: 'button',
        'aria-expanded': open,
        'data-chat-code-fold': '',
        onClick: () => setOpen(!open),
        className: 'flex h-6 min-w-0 flex-1 items-center gap-1.5 px-2 text-left text-[12px]',
      }, createElement(ChevronRight, { className: `size-3.5 shrink-0 ${open ? 'rotate-90' : ''}`, 'aria-hidden': true }), 'Code',
      about ? createElement('span', { className: 'min-w-0 truncate text-muted-foreground' }, about) : null) : null,
      createElement(CopyButton, { text }),
    ),
    !inReply || open ? createElement(
      'pre',
      {
        ...props,
        className: `${BODY} font-mono text-[13px] leading-[1.7] [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[13px]`,
      },
      isValidElement<{ className?: string; children?: ReactNode }>(child) ? createElement(FenceCode, { text, child }) : children,
    ) : null,
  )
}
