/**
 * A pull request's description as the review shows it (086-review-rework): its Markdown, with the HTML GitHub keeps in
 * descriptions turned into Markdown the window draws, since the window draws no raw HTML, and the images it shows.
 * Pure. The window draws what `describedMarkdown` gives, and the host fetches only the images `descriptionImages` names,
 * so the two read a description the same way.
 *
 * The user, 2026-12-03: "description should be a whole panel like extending sidebar to the right, where it will render
 * images and more".
 */

/** Words between backticks: code, kept exactly as written. */
const CODE_SPAN = /(`+)(?!`)[\s\S]*?[^`]\1(?!`)/g
/** A Markdown image: its words and its address, written bare or between angle brackets, and an optional title. */
const IMAGE = /!\[[^\]]*\]\(\s*(?:<([^>\n]+)>|([^\s)]+))(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g
/** One attribute of an HTML tag, quoted either way or bare. */
const ATTRIBUTE = /([a-zA-Z][\w:-]*)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g
/** The tags GitHub keeps in descriptions that only shape the words: they go, and the words stay. */
const SHAPE_TAGS = /<\/?(?:details|p|div|span|center|picture|source|sub|sup|ins|small|big|u|font|b|strong|i|em|kbd|dl|dt|dd)\b[^>]*>/gi

const onTheWeb = (address: string) => /^https?:\/\//i.test(address)

function attributes(tag: string): Record<string, string> {
  const found: Record<string, string> = {}
  for (const [, name, double, single, bare] of tag.matchAll(ATTRIBUTE)) found[name!.toLowerCase()] = double ?? single ?? bare ?? ''
  return found
}

/** Words as Markdown keeps them inside a link's or an image's brackets. */
const bracketed = (words: string) => words.replace(/\s+/g, ' ').replace(/([[\]\\])/g, '\\$1').trim()

/**
 * The lines of a description cut where fenced code starts and ends, as CommonMark reads a fence: three or more backticks
 * or tildes, closed by a line of at least as many of the same. A fence left open runs to the end.
 */
function fenced(text: string): { code: boolean; text: string }[] {
  const parts: { code: boolean; text: string }[] = []
  let words: string[] = []
  let code: string[] = []
  let fence: string | null = null
  const flushWords = () => {
    if (words.length) parts.push({ code: false, text: words.join('\n') })
    words = []
  }
  for (const line of text.split('\n')) {
    if (fence) {
      code.push(line)
      const closing = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1]
      if (closing && closing[0] === fence[0] && closing.length >= fence.length) {
        parts.push({ code: true, text: code.join('\n') })
        code = []
        fence = null
      }
      continue
    }
    const opening = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (opening) {
      flushWords()
      fence = opening
      code = [line]
    } else {
      words.push(line)
    }
  }
  flushWords()
  if (fence) parts.push({ code: true, text: code.join('\n') })
  return parts
}

/** Calls `change` on the words outside code, keeping fences and code spans exactly as they were written. */
function outsideCode(text: string, change: (words: string) => string): string {
  return fenced(text)
    .map((part) => {
      if (part.code) return part.text
      const spans: string[] = []
      const held = part.text.replace(CODE_SPAN, (span) => `\u0000${spans.push(span) - 1}\u0000`)
      return change(held).replace(/\u0000(\d+)\u0000/g, (_, at: string) => spans[Number(at)]!)
    })
    .join('\n')
}

/** The HTML GitHub keeps in a description, as Markdown. */
function htmlAsMarkdown(words: string): string {
  return (
    words
      // The comments a template leaves for its author.
      .replace(/<!--[\s\S]*?-->/g, '')
      // A pasted image is an <img>: it becomes an image on its own lines. One that is not on the web goes.
      .replace(/<img\b[^>]*>/gi, (tag) => {
        const { src, alt } = attributes(tag)
        return src && onTheWeb(src) ? `\n\n![${bracketed(alt || 'image')}](<${src}>)\n\n` : ''
      })
      // A video is a link to it: the window plays nothing.
      .replace(/<video\b[^>]*>[\s\S]*?<\/video>|<video\b[^>]*\/?>/gi, (tag) => {
        const src = attributes(tag).src ?? /<source\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]
        return src && onTheWeb(src) ? `\n\n[A video](<${src}>)\n\n` : ''
      })
      .replace(/<br\s*\/?>/gi, '  \n')
      // A folded section's title stands as a bold line above what it held.
      .replace(/<summary\b[^>]*>([\s\S]*?)<\/summary>/gi, (_, title: string) => `\n\n**${title.trim()}**\n\n`)
      .replace(/<a\b[^>]*>([\s\S]*?)<\/a>/gi, (tag, words: string) => {
        const { href } = attributes(tag)
        return href && onTheWeb(href) ? `[${bracketed(words.replace(/<[^>]*>/g, ''))}](<${href}>)` : words
      })
      .replace(SHAPE_TAGS, '')
      // Three or more line ends, as the tags taken out leave them, are one blank line.
      .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n')
  )
}

/** Calls `visit` on the words outside code without restoring placeholders or rejoining the document. */
function visitOutsideCode(text: string, visit: (words: string) => void): void {
  for (const part of fenced(text)) {
    if (part.code) continue
    let index = 0
    const held = part.text.replace(CODE_SPAN, () => `\u0000${index++}\u0000`)
    visit(held)
  }
}

/** A description as the window draws it: Markdown, with the HTML GitHub keeps turned into Markdown, and code as it was. */
export function describedMarkdown(description: string): string {
  return outsideCode(description.replace(/\r\n?/g, '\n'), htmlAsMarkdown).trim()
}

/** The images a description shows that are on the web, each once, in the order it shows them. */
export function descriptionImages(description: string): string[] {
  const markdown = describedMarkdown(description)
  if (!markdown.includes('![')) return []
  const found = new Set<string>()
  visitOutsideCode(markdown, (words) => {
    for (const [, angled, bare] of words.matchAll(IMAGE)) {
      const address = (angled ?? bare ?? '').trim()
      if (onTheWeb(address)) found.add(address)
    }
  })
  return [...found]
}
