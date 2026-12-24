import { constants } from 'node:fs'
import { open, readdir, realpath } from 'node:fs/promises'
import { homedir } from 'node:os'
import { isAbsolute, join, sep } from 'node:path'

const textFile = /\.(?:md|txt|json|[cm]?[jt]sx?|rs|go|py|swift|rb|[ch](?:pp)?|cs|tla|toml|css|html|kt|java|gd|lua|sql|sh|ini|ya?ml)$/i
const omit = /^(?:build|vendor|intermediate|dist|node_modules|binaries|saved|deriveddatacache|coverage|target|content|log|logs|cache|tmp)$/i
const sensitive = /(?:credential|secret|keychain|passwd|password|api[-_]?key|private[-_]?key|access[-_]?token|\.lock\b|auth\.json)/i
const words = (s: string) => [...new Set(s.toLowerCase().match(/[\p{L}\d]{4,}/gu) ?? [])].slice(0, 24)
const rank = (s: string, q: string[]) => q.reduce((n, word) => s.includes(word) ? n + 1 : n, 0)
const safe = (s: string) => sensitive.test(s) || /(?:bearer\s+|BEGIN .+ KEY|(?:sk-|ghp_|AKIA)[a-z0-9_-]{12,}|:\/\/[^/\s]+@)/i.test(s) ? '[withheld]' : s.slice(0, 260)
type Fetch = (url: string, options: RequestInit) => Promise<Response>

/** A room owns one bounded, immutable reading of each requested file. No model-provided paths reach a shell. */
export class Library {
  private root = ''
  private names = new Set<string>()
  private pages = new Map<string, Promise<string[]>>()
  private citations = new Map<string, string>()
  private searches = new Map<string, Promise<string>>()
  private request?: Fetch

  static async open(project: string, web: boolean, request: Fetch = fetch): Promise<Library> {
    const book = new Library()
    if (web) book.request = request
    if (!project) return book
    if (!isAbsolute(project)) throw Error('Use a full project path.')
    const [root, home] = await Promise.all([realpath(project), realpath(homedir())])
    if (root === sep || root === home || home.startsWith(root + sep) || root.split(sep).some(part => part.startsWith('.'))) {
      throw Error('Choose a project folder, not Home, a parent or a private directory.')
    }
    book.root = root
    const queue = ['']
    for (let i = 0; i < queue.length && i < 500 && book.names.size < 5000; i++) {
      const folder = join(book.root, queue[i])
      if (await realpath(folder) !== folder) continue
      const entries = await readdir(folder, { withFileTypes: true })
      for (const entry of entries) {
        const name = entry.name
        if (name.startsWith('.') || sensitive.test(name) || /[\r\n]/.test(name)) continue
        const file = join(queue[i], name)
        if (entry.isDirectory() && !omit.test(name) && queue.length < 500) queue.push(file)
        if (entry.isFile() && textFile.test(name) && book.names.size < 5000) book.names.add(file)
      }
    }
    return book
  }

  index(topic: string): string[] {
    const terms = words(topic)
    return [...this.names].map(path => ({ path, score: rank(path.toLowerCase(), terms) * 4 + (/^(?:readme|plan)\.md$|\/handover\.md$/i.test(path) ? 6 : 0) }))
      .sort((a, b) => b.score - a.score || a.path.length - b.path.length || a.path.localeCompare(b.path)).slice(0, 80).map(x => x.path)
  }

  private async load(file: string) {
    const path = join(this.root, file)
    if (await realpath(path) !== path) throw Error('File moved outside the project.')
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
    try {
      const stat = await handle.stat()
      if (!stat.isFile() || stat.nlink !== 1 || await realpath(path) !== path) throw Error('Not a regular project file.')
      const bytes = Buffer.alloc(Math.min(stat.size, 512 * 1024))
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
      if (bytes.includes(0, 0) && bytes.subarray(0, bytesRead).includes(0)) throw Error('Not a text file.')
      return bytes.toString('utf8', 0, bytesRead).split(/\r?\n/).map(safe)
    } finally { await handle.close() }
  }

  async read(files: string[], topic: string, signal: AbortSignal): Promise<string> {
    if (!files.length || files.length > 4 || files.some(file => !this.names.has(file))) throw Error('Choose up to four listed project files.')
    const terms = words(topic)
    const excerpts = await Promise.all([...new Set(files)].map(async file => {
      signal.throwIfAborted()
      if (!this.pages.has(file)) {
        if (this.pages.size >= 80) throw Error('Room reading limit reached.')
        this.pages.set(file, this.load(file))
      }
      const lines = await this.pages.get(file)
      signal.throwIfAborted()
      if (!lines) return ''
      const hits = lines.map((line, i) => ({ i, score: rank(line.toLowerCase(), terms) })).filter(hit => hit.score).sort((a, b) => b.score - a.score)
      const selected = new Set<number>([0, 1, 2])
      for (const { i } of hits.slice(0, 9)) for (const n of [i - 1, i, i + 1, i + 2]) selected.add(n)
      if (!hits.length) for (let i = 3; i < 30; i++) selected.add(i)
      let excerpt = `\n${file}\n`
      for (const i of [...selected].sort((a, b) => a - b)) {
        const line = lines[i]?.trimEnd()
        if (!line || line === '[withheld]') continue
        if (excerpt.length + line.length > 3000) break
        this.citations.set(`${file}:${i + 1}`, line.trim())
        excerpt += `${i + 1}: ${line}\n`
      }
      return excerpt
    }))
    return excerpts.join('')
  }

  quote(source: string) { return this.citations.get(source) }

  async search(query: string, signal: AbortSignal) {
    if (!this.request || !/^[\p{L}\p{N} ,?-]{3,100}$/u.test(query) || sensitive.test(query)) throw Error('Web lookup unavailable or not a short public topic.')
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
          .map(i => `${i.FirstURL}: ${safe(i.Text)}`).join('\n').slice(0, 1800) || 'No public result.'
      }))
    }
    return await this.searches.get(key) ?? ''
  }
}
