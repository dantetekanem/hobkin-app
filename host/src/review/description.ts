import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import http from 'node:http'
import https from 'node:https'
import net, { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
import tls from 'node:tls'
import { describedMarkdown, descriptionImages } from '#shared/review/description.ts'
import { reviewFolder, targetOfReviewId } from '#shared/review/ids.ts'
import { sha256 } from '#shared/review/sha256.ts'
import { Unavailable, type HostHandlers } from '../commands.ts'
import { MODEL_DEADLINE_MS } from './agent.ts'
import { ghText, type GhCall } from './gh.ts'

/**
 * A pull request's description in its own panel beside the review (086-review-rework): "Make it brief", which rewrites
 * it the Presidential Brief way on the mid tier and keeps the answer in the home, on this Mac only, and the images it
 * shows, which the window cannot load from the web itself (its content policy draws only its own images and data).
 *
 * The user, 2026-12-03: "with a button option 'Make it brief', which will use presidential-brief skill to reorganize
 * (save local only for caching) the wording for easier understanding and cleaning up unnecessary things (like steps to
 * test, just need what i am reading)".
 */

export interface DescriptionSeat {
  /** The host's root: a brief is kept beside the review's own files, under `client/reviews/<folder>/`. */
  root: string
  /** The review as prepared: its title, and its pull request's description, empty or null when it has none. */
  review: (id: string) => Promise<{ title: string; description: string | null }>
  /** Asks the mid tier one question with no tools. Null when there is no model to ask. */
  ask: (call: { system: string; prompt: string; signal: AbortSignal }) => Promise<string | null>
  /** The Presidential Brief guidance Hobkin gives its agents (`presidential-brief.mjs`). */
  guidance: () => Promise<string>
  /** gh's token, for GitHub's own images of a private repository. Null when gh is not signed in. */
  token?: () => Promise<string | null>
  /** When true, permits fetching non-GitHub third-party image URLs. Defaults to false to prevent tracking-pixel IP leaks. */
  allowExternal?: boolean
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  resolve?: (hostname: string) => Promise<string[]>
}

export interface DescriptionHandlers extends Pick<HostHandlers, 'review.description-brief'> {
  'review.description-image': (args: { id: string; url: string; allowExternal?: boolean }) => Promise<{ data: string }>
}

/** Raised when what the brief is asked to do changes, so a brief kept from before is made anew. */
const BRIEF_VERSION = 1
const task = readFileSync(new URL('./description-brief.md', import.meta.url), 'utf8').trim()
const KEPT = 'description-brief.json'

/** The most an image may weigh, and how many redirects one may take. */
const IMAGE_MOST = 8 * 1024 * 1024
const REDIRECTS = 5
/** Images kept in memory, the oldest let go first. */
const IMAGES_KEPT = 64

interface KeptBrief {
  hash: string
  text: string
  at: string
}

/** GitHub's own addresses, which take the user's token: a private repository's images need it. */
const githubs = (url: URL) => url.protocol === 'https:' && (url.hostname === 'github.com' || url.hostname.endsWith('.github.com') || url.hostname === 'raw.githubusercontent.com')

/**
 * Trusted GitHub image hosts fetched automatically without risking external tracking-pixel / IP leaks:
 * `github.com`, `*.githubusercontent.com`, and `*.githubassets.com` over HTTPS.
 */
export function isTrustedGitHubImageUrl(address: string | URL): boolean {
  let url: URL
  try {
    url = typeof address === 'string' ? new URL(address) : address
  } catch {
    return false
  }
  if (url.protocol !== 'https:') return false
  const host = url.hostname.toLowerCase().replace(/\.$/, '')
  return (
    host === 'github.com'
    || (host.endsWith('.githubusercontent.com') && host.length > '.githubusercontent.com'.length)
    || (host.endsWith('.githubassets.com') && host.length > '.githubassets.com'.length)
  )
}

/** gh's token for GitHub, asked of gh at most once a minute. Null when gh is not signed in. */
export function ghTokenOf(gh: GhCall): () => Promise<string | null> {
  let kept: { token: string | null; at: number } | null = null
  return async () => {
    if (kept && Date.now() - kept.at < 60_000) return kept.token
    let token: string | null = null
    try {
      token = (await ghText(gh, ['auth', 'token'])).trim() || null
    } catch {
      token = null
    }
    kept = { token, at: Date.now() }
    return token
  }
}

/** A model's answer as the brief: the fence a model sometimes wraps all of it in taken off. */
function briefOf(said: string): string {
  const text = said.trim()
  const wrapped = /^```[\w-]*\n([\s\S]*?)\n```$/.exec(text)
  return (wrapped ? wrapped[1]! : text).trim()
}

const nonPublic = new BlockList()
for (const [address, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.168.0.0', 16],
  ['198.18.0.0', 15], ['224.0.0.0', 3],
] as const) nonPublic.addSubnet(address, prefix, 'ipv4')
const globalV6 = new BlockList()
globalV6.addSubnet('2000::', 3, 'ipv6')
for (const [address, prefix] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16]] as const) {
  nonPublic.addSubnet(address, prefix, 'ipv6')
}

function publicAddress(address: string): boolean {
  const version = isIP(address)
  if (version === 4) return !nonPublic.check(address, 'ipv4')
  return version === 6 && globalV6.check(address, 'ipv6') && !nonPublic.check(address, 'ipv6')
}

function pinnedRequest(
  url: URL,
  ip: string,
  headers: Record<string, string>,
  signal?: AbortSignal,
): Promise<Response> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(signal.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
      return
    }
    const isHttps = url.protocol === 'https:'
    const hostname = url.hostname.replace(/^\[|\]$/g, '')
    const port = url.port ? Number(url.port) : (isHttps ? 443 : 80)
    const hostHeader = url.port ? `${url.hostname}:${url.port}` : url.hostname
    const requestFn = isHttps ? https.request : http.request
    const req = requestFn(
      {
        hostname,
        port,
        path: `${url.pathname}${url.search}`,
        method: 'GET',
        headers: { ...headers, host: hostHeader },
        createConnection: isHttps
          ? () => tls.connect({ host: ip, port, ...(isIP(hostname) ? {} : { servername: hostname }) })
          : () => net.connect({ host: ip, port }),
      },
      (res) => {
        const outHeaders = new Headers()
        for (const [key, value] of Object.entries(res.headers)) {
          if (Array.isArray(value)) {
            for (const item of value) outHeaders.append(key, item)
          } else if (value !== undefined) {
            outHeaders.set(key, value)
          }
        }
        const status = res.statusCode ?? 502
        if (status === 204 || status === 304) {
          signal?.removeEventListener('abort', onAbort)
          res.destroy()
          resolve(new Response(null, { status, headers: outHeaders }))
          return
        }
        let settled = false
        let streamController: ReadableStreamDefaultController<Uint8Array> | null = null
        const finishError = (err: unknown) => {
          if (settled) return
          settled = true
          signal?.removeEventListener('abort', onAbort)
          streamController?.error(err)
          res.destroy()
          req.destroy()
        }
        const onStreamAbort = () => finishError(signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError'))
        signal?.removeEventListener('abort', onAbort)
        signal?.addEventListener('abort', onStreamAbort, { once: true })
        const stream = new ReadableStream<Uint8Array>({
          start(controller) {
            streamController = controller
            res.on('data', (chunk: Buffer | Uint8Array) => {
              if (!settled) controller.enqueue(chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk))
            })
            res.on('end', () => {
              if (settled) return
              settled = true
              signal?.removeEventListener('abort', onStreamAbort)
              controller.close()
            })
            res.on('error', finishError)
            res.on('close', () => {
              if (!settled && !res.complete) finishError(new Error('Image response closed before completion.'))
            })
          },
          cancel() {
            if (settled) return
            settled = true
            signal?.removeEventListener('abort', onStreamAbort)
            res.destroy()
            req.destroy()
          },
        })
        resolve(new Response(stream, { status, headers: outHeaders }))
      },
    )
    const onAbort = () => {
      const reason = signal?.reason ?? new DOMException('The operation was aborted.', 'AbortError')
      req.destroy(reason instanceof Error ? reason : new Error(String(reason)))
    }
    signal?.addEventListener('abort', onAbort, { once: true })
    req.on('error', (err) => {
      signal?.removeEventListener('abort', onAbort)
      reject(err)
    })
    req.end()
  })
}

/**
 * Fetches `url` by connecting directly to one of its pre-validated IP `addresses` so DNS cannot rebind between
 * validation and socket connection. Preserves the original `Host` header and TLS SNI/certificate hostname.
 */
export async function pinnedFetch(
  url: URL,
  addresses: readonly string[],
  init: { headers: Record<string, string>; signal?: AbortSignal },
): Promise<Response> {
  let lastError: unknown
  for (const ip of addresses) {
    try {
      return await pinnedRequest(url, ip, init.headers, init.signal)
    } catch (error) {
      lastError = error
      if (init.signal?.aborted) throw error
    }
  }
  throw lastError ?? new Unavailable('The image could not be fetched.')
}

async function readCappedBytes(answer: Response, limit: number): Promise<Buffer> {
  if (!answer.body) {
    const bytes = Buffer.from(await answer.arrayBuffer())
    if (bytes.length > limit) throw new Unavailable('The image is too large to show here.')
    return bytes
  }
  const reader = answer.body.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.byteLength
      if (total > limit) {
        await reader.cancel().catch(() => {})
        throw new Unavailable('The image is too large to show here.')
      }
      chunks.push(value)
    }
  } finally {
    reader.releaseLock()
  }
  return Buffer.concat(chunks, total)
}

export function descriptionHandlers(seat: DescriptionSeat): DescriptionHandlers {
  const resolve = seat.resolve ?? (async (hostname: string) => (await lookup(hostname, { all: true })).map(({ address }) => address))
  /** Briefs being made now, by review, so two presses ask the model once. */
  const making = new Map<string, Promise<{ text: string; at: string; cached: boolean }>>()
  const images = new Map<string, string>()

  const folderOf = (id: string) => {
    const target = targetOfReviewId(id)
    if (!target) throw new Unavailable('Hobkin does not know this review.')
    return join(seat.root, 'client', 'reviews', reviewFolder(target))
  }

  const readKept = (file: string): KeptBrief | null => {
    try {
      const kept = JSON.parse(readFileSync(file, 'utf8')) as Partial<KeptBrief>
      return typeof kept.hash === 'string' && typeof kept.text === 'string' && typeof kept.at === 'string' ? (kept as KeptBrief) : null
    } catch {
      return null
    }
  }

  const makeBrief = async (id: string, again: boolean) => {
    const { title, description } = await seat.review(id)
    if (!description?.trim()) throw new Unavailable('This pull request has no description to make brief.')
    const folder = folderOf(id)
    const file = join(folder, KEPT)
    const hash = sha256(`${BRIEF_VERSION}\n${description}`)
    const kept = again ? null : readKept(file)
    if (kept?.hash === hash) return { text: kept.text, at: kept.at, cached: true }

    const system = `${(await seat.guidance()).trim()}\n\n${task}`
    const prompt = `The pull request: ${title}\n\n<<<DESCRIPTION\n${describedMarkdown(description)}\nDESCRIPTION>>>`
    const said = await seat.ask({ system, prompt, signal: AbortSignal.timeout(MODEL_DEADLINE_MS) })
    if (said == null) throw new Unavailable('Hobkin has no mid tier model to make it brief. Settings › Models names one.')
    const text = briefOf(said)
    if (!text) throw new Unavailable('The model gave no brief. Try again.')

    const at = new Date().toISOString()
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify({ hash, text, at } satisfies KeptBrief), { mode: 0o600 })
    return { text, at, cached: false }
  }

  /** Fetches one address, following its redirects by hand, so the token goes to GitHub's own addresses and nowhere else. */
  const fetchImage = async (address: string, allowExternal: boolean): Promise<string> => {
    let url = new URL(address)
    for (let hop = 0; hop <= REDIRECTS; hop += 1) {
      if (!allowExternal && !isTrustedGitHubImageUrl(url)) {
        throw new Unavailable('External image addresses are not fetched automatically. Only GitHub-hosted images load by default.')
      }
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      const addresses = isIP(hostname) ? [hostname] : await resolve(hostname).catch(() => [])
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !addresses.length || !addresses.every(publicAddress)) {
        throw new Unavailable('The image address must be on the public network.')
      }
      const headers: Record<string, string> = { accept: 'image/*' }
      const token = githubs(url) ? await seat.token?.() : null
      if (token) headers.authorization = `token ${token}`
      const signal = AbortSignal.timeout(30_000)
      const answer = seat.fetch
        ? await seat.fetch(url.href, { headers, redirect: 'manual', signal })
        : await pinnedFetch(url, addresses, { headers, signal })
      const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get('location') : null
      if (next) {
        await answer.body?.cancel().catch(() => {})
        url = new URL(next, url)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') break
        continue
      }
      if (!answer.ok) {
        await answer.body?.cancel().catch(() => {})
        throw new Unavailable(`The image could not be fetched: its server answered ${answer.status}.`)
      }
      const type = (answer.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      if (!type.startsWith('image/')) {
        await answer.body?.cancel().catch(() => {})
        throw new Unavailable('That address is not an image.')
      }
      const size = Number(answer.headers.get('content-length') ?? 0)
      if (size > IMAGE_MOST) {
        await answer.body?.cancel().catch(() => {})
        throw new Unavailable('The image is too large to show here.')
      }
      const bytes = await readCappedBytes(answer, IMAGE_MOST)
      return `data:${type};base64,${bytes.toString('base64')}`
    }
    throw new Unavailable('The image could not be fetched: it moved too many times.')
  }

  return {
    'review.description-brief': ({ id, again = false }) => {
      const under = making.get(id)
      if (under) return under
      const made = makeBrief(id, again).finally(() => making.delete(id))
      making.set(id, made)
      return made
    },
    'review.description-image': async ({ id, url, allowExternal }) => {
      const { description } = await seat.review(id)
      if (!descriptionImages(description ?? '').includes(url)) throw new Unavailable("That image is not in this pull request's description.")
      const externalAllowed = allowExternal === true || seat.allowExternal === true
      if (!externalAllowed && !isTrustedGitHubImageUrl(url)) {
        throw new Unavailable('External image addresses are not fetched automatically. Only GitHub-hosted images load by default.')
      }
      const kept = images.get(url)
      if (kept) return { data: kept }
      const data = await fetchImage(url, externalAllowed)
      images.set(url, data)
      if (images.size > IMAGES_KEPT) images.delete(images.keys().next().value!)
      return { data }
    },
  }
}
