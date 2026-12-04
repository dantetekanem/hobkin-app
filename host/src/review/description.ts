import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { lookup } from 'node:dns/promises'
import { BlockList, isIP } from 'node:net'
import { join } from 'node:path'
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
  /** The Presidential Brief guidance hobkin gives its agents (`presidential-brief.mjs`). */
  guidance: () => Promise<string>
  /** gh's token, for GitHub's own images of a private repository. Null when gh is not signed in. */
  token?: () => Promise<string | null>
  fetch?: (url: string, init?: RequestInit) => Promise<Response>
  resolve?: (hostname: string) => Promise<string[]>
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

export function descriptionHandlers(seat: DescriptionSeat): Pick<HostHandlers, 'review.description-brief' | 'review.description-image'> {
  const doFetch = seat.fetch ?? fetch
  const resolve = seat.resolve ?? (async (hostname: string) => (await lookup(hostname, { all: true })).map(({ address }) => address))
  /** Briefs being made now, by review, so two presses ask the model once. */
  const making = new Map<string, Promise<{ text: string; at: string; cached: boolean }>>()
  const images = new Map<string, string>()

  const folderOf = (id: string) => {
    const target = targetOfReviewId(id)
    if (!target) throw new Unavailable('hobkin does not know this review.')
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
    if (said == null) throw new Unavailable('hobkin has no mid tier model to make it brief. Settings › Models names one.')
    const text = briefOf(said)
    if (!text) throw new Unavailable('The model gave no brief. Try again.')

    const at = new Date().toISOString()
    if (!existsSync(folder)) mkdirSync(folder, { recursive: true, mode: 0o700 })
    writeFileSync(file, JSON.stringify({ hash, text, at } satisfies KeptBrief), { mode: 0o600 })
    return { text, at, cached: false }
  }

  /** Fetches one address, following its redirects by hand, so the token goes to GitHub's own addresses and nowhere else. */
  const fetchImage = async (address: string): Promise<string> => {
    let url = new URL(address)
    for (let hop = 0; hop <= REDIRECTS; hop += 1) {
      const hostname = url.hostname.replace(/^\[|\]$/g, '')
      const addresses = isIP(hostname) ? [hostname] : await resolve(hostname).catch(() => [])
      if ((url.protocol !== 'https:' && url.protocol !== 'http:') || !addresses.length || !addresses.every(publicAddress)) {
        throw new Unavailable('The image address must be on the public network.')
      }
      const headers: Record<string, string> = { accept: 'image/*' }
      const token = githubs(url) ? await seat.token?.() : null
      if (token) headers.authorization = `token ${token}`
      const answer = await doFetch(url.href, { headers, redirect: 'manual', signal: AbortSignal.timeout(30_000) })
      const next = answer.status >= 300 && answer.status < 400 ? answer.headers.get('location') : null
      if (next) {
        url = new URL(next, url)
        if (url.protocol !== 'https:' && url.protocol !== 'http:') break
        continue
      }
      if (!answer.ok) throw new Unavailable(`The image could not be fetched: its server answered ${answer.status}.`)
      const type = (answer.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase()
      if (!type.startsWith('image/')) throw new Unavailable('That address is not an image.')
      const size = Number(answer.headers.get('content-length') ?? 0)
      if (size > IMAGE_MOST) throw new Unavailable('The image is too large to show here.')
      const bytes = Buffer.from(await answer.arrayBuffer())
      if (bytes.length > IMAGE_MOST) throw new Unavailable('The image is too large to show here.')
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
    'review.description-image': async ({ id, url }) => {
      const { description } = await seat.review(id)
      if (!descriptionImages(description ?? '').includes(url)) throw new Unavailable("That image is not in this pull request's description.")
      const kept = images.get(url)
      if (kept) return { data: kept }
      const data = await fetchImage(url)
      images.set(url, data)
      if (images.size > IMAGES_KEPT) images.delete(images.keys().next().value!)
      return { data }
    },
  }
}
