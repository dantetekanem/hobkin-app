import { ChevronDown, ExternalLink } from 'lucide-react'
import { createContext, memo, useContext, useMemo, useState, type ComponentProps } from 'react'
import ReactMarkdown, { defaultUrlTransform, type Components } from 'react-markdown'
import remarkGfm from 'remark-gfm'
import { cn } from '@/lib/utils.ts'
import { CARD_ROW, LinkCard, cardName, onlyWebPictures, rehypeCardLines } from '../viewer/link-card.ts'
import { localPathOf, rehypeCodePaths, remarkFilePaths } from '../viewer/paths.ts'
import { bindNativeDestination } from '../viewer/native-link.ts'
import { ShownFile } from '../viewer/shown-file.ts'
import { keepSlackLinks } from '../viewer/slack-links.ts'
import { foldsOf, type ReportPart } from './folds.ts'
import { foldLabel, foldStartsOpen } from './reader-model.ts'
import { reportLinkOf } from './report-link.ts'
import { extractFoldOnlyLinks, standaloneWebLinks, type ReportLinkItem } from './report-links.ts'
import { reportTextBlocks } from './text-selection-binding.ts'

/**
 * A report's Markdown, set for reading. What a run wrote is never markup of ours: raw HTML shows as the text it
 * is, a link keeps only a safe address and opens outside the app, and a picture is never fetched from an address,
 * because an address a report chose could tell someone it was read. A picture of a file on this Mac does draw, read
 * by the host (`viewer/shown-file.ts`). A link to another report (`report-link.ts`) opens it in
 * the reader instead. A local file path, in its words or its code, is a link the app's catcher opens in the file
 * sheet (`viewer/paths.ts`, `viewer/catch.ts`). The one HTML it draws is a fold, `<details>` with its
 * `<summary>` (`folds.ts`), whose inside is Markdown under these same rules.
 */

type Tag = keyof Components & keyof React.JSX.IntrinsicElements

/** A plain element with the reader's classes. A class Markdown set itself, such as a code block's language, is kept. */
const styled =
  <Name extends Tag>(Tag: Name, className: string) =>
  ({ node: _node, className: given, ...props }: ComponentProps<Name> & { node?: unknown }) => {
    const Element = Tag as React.ElementType
    return <Element {...props} className={given ? `${given} ${className}` : className} />
  }

const PRE =
  'my-4 overflow-x-auto rounded-2xl bg-code-bg px-4 py-3 font-mono text-[13px] leading-[1.7] text-code-text [&_code]:bg-transparent [&_code]:p-0 [&_code]:text-[13px]'

const LINK = 'underline decoration-border-strong underline-offset-[3px] transition-colors duration-[160ms] ease-[ease] hover:decoration-foreground'
const WEB_LINK = 'break-words text-foreground underline decoration-border-strong underline-offset-[3px] transition-colors duration-[160ms] ease-[ease] hover:decoration-foreground'

const isWebHref = (href: string | undefined): href is string => typeof href === 'string' && /^https?:\/\//i.test(href)

/** Plain inline underlined links for standalone report URLs and links surfaced from folds, with no boxes. */
export function ReportLinkStrip({ links, className = '' }: { links: readonly ReportLinkItem[]; className?: string }) {
  if (links.length === 0) return null
  return (
    <div data-report-link-strip="" className={`flex flex-wrap items-baseline gap-x-4 gap-y-1.5 text-[15px] leading-snug ${className}`.trim()}>
      {links.map((item) => (
        <a key={item.href} href={item.href} target="_blank" rel="noopener noreferrer" title={item.href} data-report-link-chip="" data-ui-native-address="" className="group inline-flex max-w-full items-baseline gap-1.5 text-foreground no-underline">
          <span className="min-w-0 truncate underline decoration-border-strong underline-offset-[3px] transition-colors group-hover:decoration-foreground">{item.label}</span>
          {item.label !== item.host ? (
            <span className="shrink-0 text-[13px] text-muted-foreground">{item.host}</span>
          ) : item.path ? (
            <span className="min-w-0 truncate text-[13px] text-muted-foreground">{item.path}</span>
          ) : null}
          <ExternalLink className="size-3 shrink-0 self-center text-muted-foreground transition-colors group-hover:text-foreground" aria-hidden="true" />
        </a>
      ))}
    </div>
  )
}

/** Opens the report a link names, in the reader. Where nothing provides it, such a link does nothing. */
export const OpenReport = createContext<((id: string) => void) | null>(null)

/** A link to a report keeps its address so its press can find the report. Every other address goes through react-markdown's own rule. */
const keepReportLinks = (url: string, key: string) => (key === 'href' && reportLinkOf(url) !== null ? url : keepSlackLinks(defaultUrlTransform)(url))

function Link({ node: _node, href, children, ...props }: ComponentProps<'a'> & { node?: unknown }) {
  const openReport = useContext(OpenReport)
  const file = localPathOf(href)
  if (file) return <a {...props} href="#" data-file={file} title={file} className={LINK}>{children}</a>
  const id = reportLinkOf(href)
  if (id === null) {
    if (isWebHref(href)) {
      return (
        <a {...props} href={href} target="_blank" rel="noopener noreferrer" data-ui-native-address="" className={WEB_LINK}>
          {children}
          <ExternalLink className="ml-0.5 inline size-3 shrink-0 align-[-0.12em] opacity-70" aria-hidden="true" />
        </a>
      )
    }
    return <a {...props} href={href} target="_blank" rel="noopener noreferrer" data-ui-native-address="" className={LINK}>{children}</a>
  }
  return (
    <a
      {...props}
      href={href}
      data-ui-native-destination={openReport ? 'report' : undefined}
      ref={node => { if (node && openReport) bindNativeDestination(node, {kind:'report',id,open:() => openReport(id)}) }}
      onClick={(event) => {
        event.preventDefault()
        openReport?.(id)
      }}
      className={LINK}
    >
      {children}
    </a>
  )
}

const PARAGRAPH = 'my-[15px] first:mt-0 last:mb-0'
const components: Components = {
  // Pictures of web pages on lines of their own draw side by side as a row of cards (`link-card.ts`), and standalone
  // web URLs on their own lines draw as clean clickable links rather than raw URL strings.
  p: ({ node, className: given, ...props }) => {
    if (onlyWebPictures(node)) return <div className={`mt-3 first:mt-0 ${CARD_ROW}`}>{props.children}</div>
    const links = standaloneWebLinks(node)
    if (links) return <ReportLinkStrip links={links} className={PARAGRAPH} />
    return <p {...props} data-report-text-block="" ref={element => {
      if (element) { const revision = {}; reportTextBlocks.set(element, revision); return () => { if (reportTextBlocks.get(element) === revision) reportTextBlocks.delete(element) } }
    }} className={given ? `${given} ${PARAGRAPH}` : PARAGRAPH} />
  },
  h1: styled('h1', 'mt-7 mb-2 font-heading text-[21px] leading-snug font-semibold first:mt-0'),
  h2: styled('h2', 'mt-7 mb-2 font-heading text-[18px] leading-snug font-semibold first:mt-0'),
  h3: styled('h3', 'mt-5 mb-1.5 font-heading text-[16px] leading-snug font-semibold first:mt-0'),
  h4: styled('h4', 'mt-5 mb-1.5 font-heading text-[15px] leading-snug font-medium first:mt-0'),
  ul: styled('ul', 'my-[15px] list-disc pl-5 [&_ul]:my-1'),
  ol: styled('ol', 'my-[15px] list-decimal pl-5 [&_ol]:my-1'),
  li: styled('li', 'my-1 pl-1 marker:text-muted-foreground'),
  blockquote: styled('blockquote', 'my-[15px] border-l-2 border-border-strong pl-3.5 text-muted-foreground'),
  hr: styled('hr', 'my-6 border-border'),
  strong: styled('strong', 'font-semibold'),
  em: styled('em', 'italic'),
  // Inline code. Inside a block, `pre` takes the look over.
  code: styled('code', 'rounded-md bg-surface-2 px-1 py-0.5 font-mono text-[0.86em]'),
  pre: styled('pre', PRE),
  th: styled('th', 'border-b border-border-strong px-3 py-2 text-left font-heading text-[13px] font-semibold first:pl-0'),
  td: styled('td', 'border-b border-border px-3 py-2 align-top tabular-nums first:pl-0'),
  // A wide table scrolls by itself and never widens the reader.
  table: ({ node: _node, ...props }) => (
    <div className="my-4 overflow-x-auto">
      <table {...props} className="w-full border-collapse text-[15px]" />
    </div>
  ),
  a: Link,
  // A picture of a file on this Mac draws in the report, as in the chat (`shown-file.ts`), and one of a web page as the
  // card an agent kept for it (`link-card.ts`). Without one it shows as its words, linked to where it is: nothing loads
  // from the network until the user opens it.
  img: ({ alt, src }) => {
    const file = typeof src === 'string' ? localPathOf(src) : null
    if (file) return <ShownFile path={file} words={alt} />
    if (typeof src === 'string' && cardName(src)) return <LinkCard href={src} words={alt} />
    return (
      <a href={typeof src === 'string' ? src : undefined} target="_blank" rel="noopener noreferrer" data-ui-native-address="" className={LINK}>
        {alt || 'image'}
      </a>
    )
  },
}

const plugins = [remarkGfm, remarkFilePaths]
const rehypePlugins = [rehypeCodePaths, rehypeCardLines]

/** What a fold's label may hold of Markdown: marks within a line. Anything else in it shows as its words. */
const LABEL_MARKS = ['strong', 'em', 'del', 'code', 'a']

/** Plain gold disclosure ("See more" / "See less" for Verification/Details), no box; small folds start expanded. */
function ReportFold({ part }: { part: Extract<ReportPart, { kind: 'fold' }> }) {
  const [open, setOpen] = useState(() => foldStartsOpen(part))
  const label = foldLabel(part.summary, open)
  const isGeneric = label === 'See more' || label === 'See less'

  return (
    <details
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="mt-[17px] first:mt-0"
    >
      <summary className="inline-flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-[15.5px] font-medium text-sun-fg transition-opacity hover:opacity-80 focus-visible:outline [&::-webkit-details-marker]:hidden">
        {isGeneric ? (
          <span>{label}</span>
        ) : (
          <ReactMarkdown remarkPlugins={plugins} rehypePlugins={rehypePlugins} components={components} urlTransform={keepReportLinks} allowedElements={LABEL_MARKS} unwrapDisallowed>
            {part.summary}
          </ReactMarkdown>
        )}
        <ChevronDown aria-hidden="true" className={cn('size-4 shrink-0 transition-transform duration-[160ms] ease-out', open && 'rotate-180')} />
      </summary>
      <div className="mt-3">
        <Parts parts={part.parts} />
      </div>
    </details>
  )
}

function Parts({ parts, foldLinks = [] }: { parts: readonly ReportPart[]; foldLinks?: readonly ReportLinkItem[] }) {
  const firstFold = foldLinks.length > 0 ? parts.findIndex((part) => part.kind === 'fold') : -1
  return (
    <>
      {parts.map((part, index) =>
        part.kind === 'markdown' ? (
          <ReactMarkdown key={index} remarkPlugins={plugins} rehypePlugins={rehypePlugins} components={components} urlTransform={keepReportLinks}>
            {part.text}
          </ReactMarkdown>
        ) : (
          <div key={index}>
            {index === firstFold ? <ReportLinkStrip links={foldLinks} className="my-3" /> : null}
            <ReportFold part={part} />
          </div>
        ),
      )}
    </>
  )
}

/** A failed run's raw error, which hobkin collapses at the end of its report, is one of its folds: "Error details", over the error as code. */
export const ReportMarkdown = memo(function ReportMarkdown({ text }: { text: string }) {
  const parts = useMemo(() => foldsOf(text), [text])
  const foldLinks = useMemo(() => extractFoldOnlyLinks(parts), [parts])
  return <Parts parts={parts} foldLinks={foldLinks} />
})
