/**
 * Local file paths in Markdown (_specs/027-links-and-files). A full path or one that starts with `~/` is shown as a
 * link that opens the viewer: in the chat's words and inline code, and in a report's code as well. No JSX here, so
 * the tests can run it with Node alone.
 */

/**
 * A path in running text. Only `~/` and the folders a Mac has at its top are taken, so `and/or`, `/api/users` and
 * a route in prose stay words. A path in a link's own destination needs none of this: any full path counts there.
 */
const ROOT = String.raw`(?:~|\/(?:Users|Volumes|private|tmp|var|opt|etc|usr|home|Applications|Library|System|Developer))`
// A file with an extension can contain spaces on its own line or alone in inline code.
// Don't cross a space before / or ~/, which starts a separate path.
const SEGMENT = String.raw`[\w.@+%~-]+(?: +[\w.@+%-]+)*`
const PATH = new RegExp(
  String.raw`^${ROOT}(?:\/${SEGMENT})+\.[a-zA-Z0-9]+(?=[ \t]*$)|(?<![\w.:/@~-])${ROOT}(?:\/[\w.@+%~-]+)+`,
  'gm',
)

/** A sentence's end is not part of the path before it. */
const TRAILING = /[.,;:!?%+~@-]+$/

export type PathPiece = { text: string } | { path: string }

/** Text cut into plain words and the paths among them, in order. */
export function splitPaths(text: string): PathPiece[] {
  const pieces: PathPiece[] = []
  let from = 0
  for (const match of text.matchAll(PATH)) {
    const path = match[0].replace(TRAILING, '')
    if (!/\/[^/]+$/.test(path)) continue
    if (match.index > from) pieces.push({ text: text.slice(from, match.index) })
    pieces.push({ path })
    from = match.index + path.length
  }
  if (from < text.length || pieces.length === 0) pieces.push({ text: text.slice(from) })
  return pieces
}

/** The file a link destination names: a full path or one that starts with `~/`. Anything else, such as an address or `#top`, is null. */
export function localPathOf(href: string | undefined | null): string | null {
  if (!href || !/^(\/(?!\/)|~\/)/.test(href)) return null
  try {
    return decodeURI(href)
  } catch {
    return href
  }
}

interface Node {
  type: string
  value?: string
  url?: string
  children?: Node[]
}

const LEAVE_ALONE = new Set(['link', 'linkReference', 'definition', 'code', 'html'])

/** A remark plugin: a path in text, or a whole inline code that is one, becomes a link to the file. */
export function remarkFilePaths() {
  const link = (path: string, child: Node): Node => ({ type: 'link', url: path, children: [child] })
  const walk = (parent: Node) => {
    if (!parent.children || LEAVE_ALONE.has(parent.type)) return
    const children = parent.children
    let changed: Node[] | undefined
    for (let i = 0; i < children.length; i++) {
      const child = children[i]!
      if ((child.type === 'text' || child.type === 'inlineCode') && child.value?.includes('/')) {
        const pieces = splitPaths(child.value)
        const only = pieces.length === 1 ? pieces[0] : undefined
        if (child.type === 'text' && !(only && 'text' in only)) {
          changed ??= children.slice(0, i)
          for (const piece of pieces) changed.push('path' in piece ? link(piece.path, { type: 'text', value: piece.path }) : { type: 'text', value: piece.text })
          continue
        }
        if (child.type === 'inlineCode' && only && 'path' in only && only.path === child.value) {
          (changed ??= children.slice(0, i)).push(link(child.value, child))
          continue
        }
      } else if (child.children) walk(child)
      changed?.push(child)
    }
    if (changed) parent.children = changed
  }
  return (tree: Node) => walk(tree)
}

interface HastNode {
  type: string
  tagName?: string
  value?: string
  properties?: Record<string, unknown>
  children?: HastNode[]
}

/**
 * A rehype plugin for code that `remarkFilePaths` leaves alone: a path inside a code block's lines, or inside an inline
 * code with other words, becomes a link to the file, and the code keeps its words. Code already in a link stays as it is.
 */
export function rehypeCodePaths() {
  const link = (path: string): HastNode => ({
    type: 'element',
    tagName: 'a',
    properties: { href: encodeURI(path) },
    children: [{ type: 'text', value: path }],
  })

  /** A text's words, with each path among them a link. */
  const withLinks = (text: string): HastNode[] =>
    splitPaths(text).map((piece) => ('path' in piece ? link(piece.path) : { type: 'text', value: piece.text }))

  const walk = (parent: HastNode) => {
    for (const child of parent.children ?? []) {
      if (child.tagName === 'a') continue
      if (child.tagName === 'code') {
        child.children = child.children?.flatMap((part) => (part.type === 'text' && part.value ? withLinks(part.value) : [part]))
      } else {
        walk(child)
      }
    }
  }
  return (tree: HastNode) => walk(tree)
}
