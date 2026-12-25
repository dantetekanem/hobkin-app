import { readdir, realpath } from 'node:fs/promises'
import { basename, join } from 'node:path'
import { projectFolder, readRegular, textFile } from './sources/files.ts'
import { mark, mentionsSecret, privatePath, withhold } from './sources/privacy.ts'

const omit = /^(?:build|vendor|intermediate|dist|node_modules|binaries|saved|deriveddatacache|coverage|target|content|log|logs|cache|tmp)$/i
const words = (s: string) => [...new Set(s.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? [])].slice(0, 24)
const rank = (s: string, q: string[]) => q.reduce((n, word) => s.includes(word) ? n + 1 : n, 0)
// A line about a secret is closed as a whole, even where no secret was recognised in it.
const closed = (s: string) => mentionsSecret(s) || /(?:bearer\s+|BEGIN .+ KEY|(?<![a-z\d])(?:sk-|ghp_|AKIA)[a-z\d_-]{12,}|:\/\/[^/\s]+@)/i.test(s)
type Fetch = (url: string, options: RequestInit) => Promise<Response>

const MOST_BYTES = 512 * 1024
/** A line, or the part of a long line that starts at character `at`. */
interface Piece { line: number; at: number; text: string }
interface Page { pieces: Piece[]; lines: number; cut: boolean }
interface Span { line: number; at: number; to: number }

const label = ({ line, at }: Piece) => at ? `${line}@${at}` : `${line}`
const ending = ({ lines, cut }: Page) => cut ? `Only the first 512 KB can be read, up to line ${lines}.` : `The file ends at line ${lines}.`

/** The part of a file that a focus names: "line 40", "lines 40-80", or "line 12@780" for inside a long line. */
function span(focus: string, files: string[]): Span | undefined {
  const found = /\blines?\s{1,3}(\d{1,7})(?:@(\d{1,7}))?(?:\s{0,3}(?:-|–|to)\s{0,3}(\d{1,7}))?(?![\w@])/i.exec(focus)
  if (!found) return undefined
  const [all, line, at = 0, to = Infinity] = found
  // "How line 40 wraps" are words to look for. A file's name next to the line is not.
  const rest = files.reduce((rest, file) => rest.replace(file, ' ').replace(basename(file), ' '), focus.replace(all, ' '))
  if (!at && to === Infinity && words(rest).length) return undefined
  return { line: Number(line), at: Number(at), to: Math.max(Number(line), Number(to)) }
}

/** A room owns one bounded, immutable reading of each requested file. No model-provided paths reach a shell. */
export class Library {
  private root = ''
  private names = new Set<string>()
  private pages = new Map<string, Promise<Page>>()
  private citations = new Map<string, string>()
  private searches = new Map<string, Promise<string>>()
  private request?: Fetch
  private references?: ReadonlyMap<string, string[]>

  /** Prepared meetings can query only the immutable owner-granted snapshot. No directory walk or web. */
  static snapshot(references: ReadonlyMap<string, string[]>): Library {
    const book = new Library()
    book.references = references
    book.names = new Set(references.keys())
    return book
  }

  static async open(project: string, web: boolean, request: Fetch = fetch): Promise<Library> {
    const book = new Library()
    if (web) book.request = request
    if (!project) return book
    book.root = await projectFolder(project)
    const queue = ['']
    for (let i = 0; i < queue.length && i < 500 && book.names.size < 5000; i++) {
      const folder = join(book.root, queue[i])
      if (await realpath(folder) !== folder) continue
      const entries = await readdir(folder, { withFileTypes: true })
      for (const entry of entries) {
        const name = entry.name
        if (name.startsWith('.') || mentionsSecret(name) || /[\r\n]/.test(name)) continue
        const file = join(queue[i], name)
        if (entry.isDirectory() && !omit.test(name) && queue.length < 500) queue.push(file)
        if (entry.isFile() && textFile.test(name) && !privatePath(file) && book.names.size < 5000) book.names.add(file)
      }
    }
    return book
  }

  index(topic: string): string[] {
    const terms = words(topic)
    return [...this.names].map(path => ({ path, score: rank(path.toLowerCase(), terms) * 4 + (/^(?:readme|plan)\.md$|\/handover\.md$/i.test(path) ? 6 : 0) }))
      .sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, 80).map(x => x.path)
  }

  private async load(file: string): Promise<Page> {
    if (this.references) return this.page(this.references.get(file) ?? [], false)
    const { bytes, stat } = await readRegular(join(this.root, file), MOST_BYTES)
    // As a stream, so a character that the limit cuts in half is left off. Details go first: a key can span lines.
    const lines = withhold(new TextDecoder().decode(bytes, { stream: true })).split(/\r?\n/)
    if (lines.at(-1) === '') lines.pop()
    return this.page(lines, stat.size > bytes.length)
  }

  private page(lines: string[], cut: boolean): Page {
    // A long line breaks at a space where it has one. A secret named just before the break closes the next piece too.
    const pieces = lines.flatMap((line, i) => [...(line || ' ').matchAll(/[^]{1,260}$|[^]{120,260}(?=\s)|[^]{1,260}/gu)]
      .map(({ index, 0: text }) => ({ line: i + 1, at: index, text: closed(line.slice(Math.max(0, index - 60), index + text.length)) ? mark : text.trimEnd() })))
    return { pieces, lines: lines.length, cut }
  }

  /** Four excerpts at most, chosen by the words of the focus, or the part of each file that the focus names. */
  async read(files: string[], focus: string, signal: AbortSignal): Promise<string> {
    if (!files.length || files.length > 4 || files.some(file => !this.names.has(file))) throw Error('Choose up to four listed project files.')
    const chosen = [...new Set(files)]
    const terms = words(focus), part = span(focus, chosen)
    const excerpts = await Promise.all(chosen.map(async file => {
      signal.throwIfAborted()
      if (!this.pages.has(file)) {
        if (this.pages.size >= 80) throw Error('Room reading limit reached.')
        this.pages.set(file, this.load(file))
      }
      const page = await this.pages.get(file)
      signal.throwIfAborted()
      if (!page) return ''
      return part ? this.part(file, page, part, 12_000 / chosen.length) : this.excerpt(file, page, terms)
    }))
    return excerpts.join('')
  }

  private excerpt(file: string, page: Page, terms: string[]) {
    const { pieces } = page
    const hits = pieces.map(({ text }, i) => ({ i, score: rank(text.toLowerCase(), terms) })).filter(hit => hit.score).sort((a, b) => b.score - a.score)
    const selected = new Set<number>([0, 1, 2])
    for (const { i } of hits.slice(0, 9)) for (const n of [i - 1, i, i + 1, i + 2]) selected.add(n)
    if (!hits.length) for (let i = 3; i < 30; i++) selected.add(i)
    let excerpt = `\n${file}\n`
    const left = new Set(pieces.filter(({ text }) => text && text !== mark))
    for (const i of [...selected].sort((a, b) => a - b)) {
      const piece = pieces[i]
      if (!left.has(piece)) continue
      if (excerpt.length + piece.text.length > 3000) break
      excerpt += this.show(file, piece)
      left.delete(piece)
    }
    const [next] = left
    return next ? `${excerpt}[Excerpts. Read on with focus "line ${label(next)}" or any range, like "lines ${next.line}-${next.line + 60}". ${ending(page)}]\n` : excerpt
  }

  /** From the named place on, without gaps, for as much as fits. */
  private part(file: string, page: Page, { line, at, to }: Span, most: number) {
    const { pieces } = page
    let excerpt = `\n${file}\n`
    const start = pieces.findLastIndex(piece => piece.line === line && piece.at <= at)
    let next: Piece | undefined
    for (const piece of start < 0 ? [] : pieces.slice(start)) {
      if (!piece.text) continue
      next = piece
      if (piece.line > to || excerpt.length + piece.text.length > most) break
      excerpt += this.show(file, piece)
      next = undefined
    }
    return `${excerpt}[${next ? `Read on with focus "line ${label(next)}". ` : ''}${ending(page)}]\n`
  }

  /** What was shown can be cited, unless it was withheld. */
  private show(file: string, piece: Piece) {
    const words = piece.text.trim()
    if (words !== mark) {
      this.citations.set(`${file}:${label(piece)}`, words)
      // A part of a long line stands for the line until its beginning was shown.
      if (piece.at && !this.citations.has(`${file}:${piece.line}`)) this.citations.set(`${file}:${piece.line}`, words)
    }
    return `${label(piece)}: ${piece.text}\n`
  }

  quote(source: string) { return this.citations.get(source) }

  async search(query: string, signal: AbortSignal) {
    if (!this.request || !/^[\p{L}\p{N} ,?-]{3,100}$/u.test(query) || mentionsSecret(query)) throw Error('Web lookup unavailable or not a short public topic.')
    const key = query.trim().toLowerCase()
    if (!this.searches.has(key)) {
      if (this.searches.size >= 5) throw Error('Public research budget reached.')
      const endpoint = new URL('https://api.duckduckgo.com/')
      endpoint.search = new URLSearchParams({ q: key, format: 'json', no_html: '1', no_redirect: '1' }).toString()
      const response = this.request(endpoint.href, { redirect: 'error', credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(7000)]) })
      this.searches.set(key, response.then(async r => {
        if (!r.ok || !r.body) throw Error('No search result.')
        const reader = r.body.getReader()
        let out = ''
        const decoder = new TextDecoder()
        try {
          for (;;) {
            const chunk = await reader.read()
            if (chunk.done) break
            out += decoder.decode(chunk.value, { stream: true })
            if (out.length > 512000) throw Error('Search response too large.')
          }
        } finally { await reader.cancel() }
        const data = JSON.parse(out + decoder.decode())
        const items = [{ Text: data.AbstractText, FirstURL: data.AbstractURL }, ...Array.isArray(data.RelatedTopics) ? data.RelatedTopics : []]
        return items.filter(i => typeof i?.Text === 'string' && i.Text && /^https?:/.test(i.FirstURL)).slice(0, 4)
          .map(i => `${i.FirstURL}: ${closed(i.Text) ? mark : withhold(i.Text).slice(0, 260)}`).join('\n').slice(0, 1800) || 'No public result.'
      }))
    }
    return await this.searches.get(key) ?? ''
  }
}
