import { linkAddress } from 'hobkin/src/cli/link-key.mjs'
import { localPathOf } from '../viewer/paths.ts'
import { foldsOf, type ReportPart } from './folds.ts'
import { reportLinkOf } from './report-link.ts'

/**
 * Pure web-link extraction and formatting helpers for reports.
 *
 * Reports never make network requests when drawn: links are formatted strictly from their Markdown text and URL
 * structure, and code blocks/spans are stripped before scanning so command examples and error logs never become chips.
 */

export interface ReportLinkItem {
  /** Normalized safe http(s) URL to open in the user's browser. */
  href: string
  /** Readable label: explicit Markdown link text, or a clean title derived from the path/host. */
  label: string
  /** Bare domain without leading `www.`. */
  host: string
  /** Clean pathname without trailing slash or noisy query string, when useful beside the host. */
  path: string | null
}

const DEFAULT_LIMIT = 6
const MAX_LABEL_CHARS = 64
const FENCE = /^ {0,3}(`{3,}|~{3,})(.*)$/
const INLINE_CODE = /(?<!`)(`+)(?!`)(?:(?!\n[ \t]*\n)[\s\S])*?(?<!`)\1(?!`)/g
const LINK_TOKEN = /!?\[([^\]\n]*)\]\((?:<(https?:\/\/[^>\n]+)>|(https?:\/\/(?:[^\s()<>]+|\([^\s()<>]*\))+))\)|https?:\/\/[^\s<>\]"']+/g
const GENERIC_SEGMENTS = new Set(['index', 'home', 'default', 'page', 'view', 'location', 'details', 'en', 'fr', 'us', 'ca', 'uk'])
const RAW_URL = /^https?:\/\//i
const OPAQUE_ID = /^(?:\d+|[0-9a-f]{16,}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const TRAILING_PUNCT = /[.,;:!?'"]+$/

function stripCode(markdown: string): string {
  const kept: string[] = []
  let opened: { mark: string; length: number } | null = null
  for (const line of markdown.split('\n')) {
    const fence = FENCE.exec(line)
    const mark = fence?.[1] ?? ''
    const rest = fence?.[2] ?? ''
    if (opened) {
      if (mark.startsWith(opened.mark) && mark.length >= opened.length && rest.trim() === '') opened = null
      continue
    }
    if (fence && (mark[0] === '~' || !rest.includes('`'))) {
      opened = { mark: mark[0]!, length: mark.length }
      continue
    }
    kept.push(line)
  }
  return kept.join('\n').replace(INLINE_CODE, ' ')
}

function trimBareUrl(raw: string): string {
  let out = raw.replace(TRAILING_PUNCT, '')
  while (out.endsWith(')')) {
    const opens = (out.match(/\(/g) ?? []).length
    const closes = (out.match(/\)/g) ?? []).length
    if (closes <= opens) break
    out = out.slice(0, -1).replace(TRAILING_PUNCT, '')
  }
  return out
}

function decodeSegment(segment: string): string {
  try {
    return decodeURIComponent(segment)
  } catch {
    return segment
  }
}

function truncate(text: string, max: number): string {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}…` : text
}

function labelFromPath(pathname: string): string | null {
  const segments = pathname
    .split('/')
    .map((part) => decodeSegment(part).replace(/\.(?:html?|php|aspx?)$/i, '').trim())
    .filter(Boolean)

  for (let index = segments.length - 1; index >= 0; index -= 1) {
    const segment = segments[index]!
    const lower = segment.toLowerCase()
    if (GENERIC_SEGMENTS.has(lower) || OPAQUE_ID.test(segment)) continue
    const words = segment.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim()
    if (words.length < 3) continue
    return truncate(`${words[0]!.toUpperCase()}${words.slice(1)}`, MAX_LABEL_CHARS)
  }
  return null
}

function cleanPathOf(pathname: string): string | null {
  const cleaned = pathname.replace(/\/index\.(?:html?|php|aspx?)$/i, '').replace(/\/+$/, '')
  if (!cleaned || cleaned === '/') return null
  return truncate(cleaned, 48)
}

/** Formats a safe http(s) URL into a concise, human-readable label and host pair, or null for unsafe addresses. */
export function formatWebLink(rawHref: string, explicitLabel?: string | null): ReportLinkItem | null {
  if (!linkAddress(rawHref)) return null
  let url: URL
  try {
    url = new URL(rawHref.trim())
  } catch {
    return null
  }
  const host = url.hostname.replace(/^www\./i, '')
  const trimmedLabel = explicitLabel?.replace(/\s+/g, ' ').trim() ?? ''
  const useExplicit = Boolean(trimmedLabel) && !RAW_URL.test(trimmedLabel)
  const label = useExplicit ? truncate(trimmedLabel, MAX_LABEL_CHARS) : (labelFromPath(url.pathname) ?? host)
  return {
    href: url.href,
    label,
    host,
    path: cleanPathOf(url.pathname),
  }
}

function collectWebLinks(markdown: string, seen: Set<string>, out: ReportLinkItem[], limit: number): void {
  if (out.length >= limit || !markdown) return
  const prose = stripCode(markdown)
  for (const match of prose.matchAll(LINK_TOKEN)) {
    if (out.length >= limit) break
    const explicitLabel = match[1]
    const rawUrl = match[2] ?? match[3] ?? trimBareUrl(match[0])
    const key = linkAddress(rawUrl)
    if (!key || seen.has(key)) continue
    const item = formatWebLink(rawUrl, explicitLabel)
    if (!item) continue
    seen.add(key)
    out.push(item)
  }
}

/** Unique safe http(s) web links found outside code in a Markdown slice, in order of appearance. */
export function extractWebLinks(markdown: string, limit = DEFAULT_LIMIT): ReportLinkItem[] {
  const out: ReportLinkItem[] = []
  collectWebLinks(markdown, new Set<string>(), out, limit)
  return out
}

function collectFromFolds(parts: readonly ReportPart[], seen: Set<string>, out: ReportLinkItem[], limit: number): void {
  for (const part of parts) {
    if (out.length >= limit) return
    if (part.kind === 'markdown') collectWebLinks(part.text, seen, out, limit)
    else collectFromFolds(part.parts, seen, out, limit)
  }
}

/**
 * When a report's visible top-level body has no web links at all, returns unique safe links tucked inside `<details>`
 * folds so the reader can surface them as clickable chips. Returns empty when visible body already links out.
 */
export function extractFoldOnlyLinks(parts: readonly ReportPart[], limit = DEFAULT_LIMIT): ReportLinkItem[] {
  for (const part of parts) {
    if (part.kind === 'markdown' && extractWebLinks(part.text, 1).length > 0) return []
  }
  const seen = new Set<string>()
  const out: ReportLinkItem[] = []
  for (const part of parts) {
    if (part.kind === 'fold') collectFromFolds(part.parts, seen, out, limit)
  }
  return out
}

/**
 * Primary web links for a collapsed short report: prefers visible body links, falling back to fold links if the
 * full report placed all of its links inside `<details>`.
 */
export function extractReportLinks(markdown: string, limit = DEFAULT_LIMIT): ReportLinkItem[] {
  const parts = foldsOf(markdown)
  const seen = new Set<string>()
  const visible: ReportLinkItem[] = []
  for (const part of parts) {
    if (part.kind === 'markdown') collectWebLinks(part.text, seen, visible, limit)
  }
  if (visible.length > 0) return visible
  return extractFoldOnlyLinks(parts, limit)
}

interface HastNode {
  type?: string
  tagName?: string
  value?: string
  properties?: { href?: unknown }
  children?: HastNode[]
}

function plainTextOnly(children: readonly HastNode[] | undefined): string | null {
  if (!Array.isArray(children) || children.length === 0) return null
  let out = ''
  for (const child of children) {
    if (child.type !== 'text' || typeof child.value !== 'string') return null
    out += child.value
  }
  return out
}

/**
 * Whether a Markdown paragraph holds only standalone http(s) links (one or more bare URLs or plain Markdown links on
 * their own lines), so the report reader can draw them as sleek clickable link chips instead of raw URL lines.
 */
export function standaloneWebLinks(node: unknown): ReportLinkItem[] | null {
  const children = (node as HastNode | undefined)?.children
  if (!Array.isArray(children) || children.length === 0) return null

  const items: ReportLinkItem[] = []
  for (const child of children) {
    if (child.type === 'text' && !child.value?.trim()) continue
    if (child.type === 'element' && child.tagName === 'br') continue
    if (child.type !== 'element' || child.tagName !== 'a') return null
    const href = typeof child.properties?.href === 'string' ? child.properties.href : ''
    if (!href || localPathOf(href) || reportLinkOf(href) !== null) return null
    const label = plainTextOnly(child.children)
    if (label === null) return null
    const item = formatWebLink(href, label)
    if (!item) return null
    items.push(item)
  }

  return items.length > 0 ? items : null
}
