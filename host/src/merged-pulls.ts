import { execFile } from 'node:child_process'
import { statSync } from 'node:fs'
import { join } from 'node:path'
import { readItems, readProjects, paths, updateItem } from 'hobkin/src/cli/work/store.mjs'
import { closeMergedPull, type SurveyPull } from 'hobkin/src/cli/work/unmerged.mjs'
import type { GhCall } from './review/gh.ts'
import { ghText } from './review/gh.ts'

/**
 * A pull request that merged or closed outside the app leaves what the window shows within about a minute. hobkin's
 * own survey runs every half hour, so this asks GitHub on the GitHub page's cadence, one call for each repository,
 * for the pull requests of the finished changes that wait on one (by the address the item names, or by its branch),
 * and of the reviewed pull requests. A merged one is closed by hobkin's own `closeMergedPull`, the path a merge from
 * a card takes. One closed without merging goes where the survey sends it: its branch stays the record.
 * It only reads GitHub, never twice a minute for one repository, and a failed read is logged and tried again.
 */

const FIELDS = 'number,title,url,state,createdAt,mergedAt,mergeCommit,additions,deletions,changedFiles,headRefName,headRefOid'
/** The most pull requests asked for in one repository, the number hobkin's survey asks for too. */
const MOST_PULLS = 200
/** How often it asks again, as often as the GitHub page reads. */
export const MERGED_PULLS_EVERY_MS = 60_000
/** Items whose work is finished and still on its branch (`finishedOnBranch` in hobkin's `unmerged.mjs`). */
const FINISHED = ['pr', 'branch']

export interface ReviewedPull {
  owner: string
  repo: string
  number: number
  /** A pull request on a code host other than GitHub is never asked of GitHub. */
  host?: string
}

export interface MergedPullsOptions {
  /** hobkin's data folder. Throws while hobkin is not open in this host. */
  data: () => string
  gh: GhCall
  /** The pull requests that still have a review standing, to see which are no longer open. */
  reviewed: () => ReviewedPull[]
  /** A reviewed pull request is no longer open: its review leaves the lists. */
  retire: (pull: ReviewedPull) => void
  /** A pull request merged or closed, by its address, so the GitHub page drops it now. */
  closed: (pull: { repo: string; number: number; url: string }) => void
  /** Something changed in hobkin's records: hobkin's state is read again and published. */
  changed: () => Promise<unknown> | void
  /** Read-only evidence changed; publish without refreshing the store. */
  evidenceChanged?: () => void
  /** The repository a folder's `origin` names, as `owner/name`. Git is asked when not given. */
  repoOf?: (folder: string) => Promise<string | null>
  /** Whether anyone is looking. While nobody is, GitHub is left alone. Always, when not given. */
  wanted?: () => boolean
  everyMs?: number
  now?: () => number
  log?: (line: string) => void
}

/** `owner/name` from a GitHub remote address, in any of its shapes. */
export function githubRepoOf(remote: string): string | null {
  const found = /github\.com[:/]([^/\s]+)\/([^/\s]+?)(?:\.git)?\/?$/i.exec(remote.trim())
  return found ? `${found[1]}/${found[2]}`.toLowerCase() : null
}

function originRepo(folder: string): Promise<string | null> {
  return new Promise((resolve) => {
    execFile('git', ['-C', folder, 'remote', 'get-url', 'origin'], { timeout: 10_000 }, (error, stdout) => resolve(error ? null : githubRepoOf(stdout)))
  })
}

type Item = { id: string; state: string; pr?: unknown; branch?: unknown; [key: string]: unknown }

interface PullIndex {
  byUrl: Map<string, SurveyPull>
  byNumber: Map<number, SurveyPull>
  byHead: Map<string, { open?: SurveyPull; merged?: SurveyPull; closed?: SurveyPull }>
}

function indexPulls(pulls: SurveyPull[]): PullIndex {
  const byUrl = new Map<string, SurveyPull>()
  const byNumber = new Map<number, SurveyPull>()
  const byHead = new Map<string, { open?: SurveyPull; merged?: SurveyPull; closed?: SurveyPull }>()
  for (let i = 0; i < pulls.length; i++) {
    const pull = pulls[i]!
    if (typeof pull.url === 'string' && !byUrl.has(pull.url)) byUrl.set(pull.url, pull)
    if (typeof pull.number === 'number' && !byNumber.has(pull.number)) byNumber.set(pull.number, pull)
    const head = pull.headRefName
    if (typeof head === 'string' && head !== '') {
      let slot = byHead.get(head)
      if (!slot) {
        slot = {}
        byHead.set(head, slot)
      }
      if (pull.state === 'OPEN' && !slot.open) slot.open = pull
      else if (pull.state === 'MERGED' && !slot.merged) slot.merged = pull
      else if (pull.state === 'CLOSED' && !slot.closed) slot.closed = pull
    }
  }
  return { byUrl, byNumber, byHead }
}

function pullFromIndex(item: Item, index: PullIndex): SurveyPull | undefined {
  const own = typeof item.pr === 'string' ? index.byUrl.get(item.pr) : undefined
  if (own?.state === 'MERGED') return own
  const branchHead = typeof item.branch === 'string' && item.branch !== '' ? item.branch : null
  const ownHead = typeof own?.headRefName === 'string' && own.headRefName !== '' ? own.headRefName : null
  const match = (field: 'open' | 'merged' | 'closed'): SurveyPull | undefined => {
    const a = branchHead ? index.byHead.get(branchHead)?.[field] : undefined
    const b = ownHead && ownHead !== branchHead ? index.byHead.get(ownHead)?.[field] : undefined
    if (a && b) return a === b ? a : a
    return a ?? b
  }
  return match('open') ?? match('merged') ?? own ?? match('closed')
}

function pullOfIndexed(item: Item, pulls: SurveyPull[], index: PullIndex): SurveyPull | undefined {
  // When both item.branch and own.headRefName differ and both match the same state, preserve exact array order from pulls.
  const own = typeof item.pr === 'string' ? index.byUrl.get(item.pr) : undefined
  if (own?.state === 'MERGED') return own
  const branchHead = typeof item.branch === 'string' && item.branch !== '' ? item.branch : null
  const ownHead = typeof own?.headRefName === 'string' && own.headRefName !== '' ? own.headRefName : null
  if (branchHead && ownHead && branchHead !== ownHead) return pullOf(item, pulls)
  return pullFromIndex(item, index)
}

/**
 * The pull request that speaks for an item, as hobkin's survey picks it (`pullOf` in `unmerged.mjs`): the one the item
 * names when it merged, else an open one on its branch, else a merged one there, else the one it names, else a closed one.
 */
export function pullOf(item: Item, pulls: SurveyPull[]): SurveyPull | undefined {
  const own = typeof item.pr === 'string' ? pulls.find((pull) => pull.url === item.pr) : undefined
  if (own?.state === 'MERGED') return own
  const heads = [item.branch, own?.headRefName].filter((head): head is string => typeof head === 'string' && head !== '')
  const inState = (state: string) => pulls.find((pull) => pull.state === state && pull.headRefName != null && heads.includes(pull.headRefName))
  return inState('OPEN') ?? inState('MERGED') ?? own ?? inState('CLOSED')
}

export class MergedPulls {
  private timer: ReturnType<typeof setInterval> | null = null
  private expiryTimer: ReturnType<typeof setTimeout> | null = null
  private running: Promise<void> | null = null
  private isClosed = false
  private readonly askedAt = new Map<string, number>()
  private readonly evidence = new Map<string, { at: number; heads: Map<string, string> }>()
  private readonly originCache = new Map<string, { stamp: string | null; repo: string | null }>()
  private generation = 0
  private readonly options: MergedPullsOptions

  constructor(options: MergedPullsOptions) {
    this.options = options
  }

  /** Looks at once, then on the GitHub page's cadence while someone is looking. */
  start(): void {
    if (this.isClosed || this.timer) return
    const every = this.options.everyMs ?? MERGED_PULLS_EVERY_MS
    this.timer = setInterval(() => {
      if (this.options.wanted?.() ?? true) void this.read()
    }, every)
    this.timer.unref?.()
  }

  /** Allow the regular poll to finish before expiring its predecessor. A failed poll clears it immediately. */
  private get lifetime(): number {
    return 2 * (this.options.everyMs ?? MERGED_PULLS_EVERY_MS)
  }

  /** Evidence belongs to one named pull and commit. */
  openAt(url: string, head: string | null): boolean {
    const repo = urlRepo(url).toLowerCase()
    const evidence = this.evidence.get(repo)
    const age = evidence ? (this.options.now ?? Date.now)() - evidence.at : Infinity
    return Boolean(head && evidence && age >= 0 && age < this.lifetime && evidence.heads.get(url) === head)
  }

  /** A disconnected host cannot carry its last GitHub observation into a new session. */
  invalidate(): void {
    this.generation++
    this.evidence.clear()
    this.scheduleExpiry()
    this.options.evidenceChanged?.()
  }

  /** The first read may occur between cadence ticks. Do not leave positive evidence on screen past its own deadline. */
  private scheduleExpiry(): void {
    if (this.expiryTimer) clearTimeout(this.expiryTimer)
    this.expiryTimer = null
    if (!this.evidence.size || this.isClosed) return
    const expiry = Math.min(...[...this.evidence.values()].map(({ at }) => at + this.lifetime))
    this.expiryTimer = setTimeout(() => {
      this.expiryTimer = null
      if (this.options.wanted?.() ?? true) void this.read()
    }, Math.max(1, expiry - (this.options.now ?? Date.now)()))
    this.expiryTimer.unref?.()
  }

  close(): void {
    this.isClosed = true
    if (this.timer) clearInterval(this.timer)
    this.timer = null
    this.scheduleExpiry()
  }

  /** One pass over every repository that has something waiting. Never throws, and never runs twice at once. */
  read(): Promise<void> {
    if (this.isClosed) return Promise.resolve()
    const generation = this.generation
    const now = (this.options.now ?? Date.now)()
    let expired = false
    for (const [repo, evidence] of this.evidence) {
      if (now - evidence.at >= this.lifetime || now < evidence.at) {
        this.evidence.delete(repo)
        expired = true
      }
    }
    if (expired) {
      this.scheduleExpiry()
      this.options.evidenceChanged?.()
    }
    if (this.running) return this.running
    this.running = this.pass()
      .catch((error: unknown) => {
        if (generation === this.generation && this.evidence.size) {
          this.evidence.clear()
          this.options.evidenceChanged?.()
        }
        this.options.log?.(`Merged pull requests: ${error instanceof Error ? error.message : String(error)}`)
      })
      .finally(() => {
        this.running = null
        if (!this.isClosed && generation !== this.generation && (this.options.wanted?.() ?? true)) void this.read()
      })
    return this.running
  }

  private async pass(): Promise<void> {
    const generation = this.generation
    const wants = await this.wants()
    if (this.isClosed || generation !== this.generation) return
    let evidenceDirty = false
    for (const repo of this.evidence.keys()) {
      if (!wants.has(repo)) {
        this.evidence.delete(repo)
        evidenceDirty = true
      }
    }
    let changed = false
    const closedUrls = new Set<string>()
    const emitClosed = (pull: { repo: string; number: number; url: string }) => {
      if (closedUrls.has(pull.url)) return
      closedUrls.add(pull.url)
      this.options.closed(pull)
    }
    for (const [repo, want] of wants) {
      if (this.isClosed || generation !== this.generation) break
      // A repository is asked at most once a minute, with a second of slack for the timer.
      const every = (this.options.everyMs ?? MERGED_PULLS_EVERY_MS) - 1000
      const now = (this.options.now ?? Date.now)()
      if (now - (this.askedAt.get(repo) ?? Number.NEGATIVE_INFINITY) < every) continue
      this.askedAt.set(repo, now)
      let pulls: SurveyPull[]
      try {
        pulls = await this.pullsOf(repo)
      } catch (error) {
        if (generation !== this.generation) return
        if (this.evidence.delete(repo)) evidenceDirty = true
        this.options.log?.(`Merged pull requests: ${repo}: ${error instanceof Error ? error.message : String(error)}`)
        continue
      }
      if (this.isClosed || generation !== this.generation) return
      const heads = new Map<string, string>()
      for (const pull of pulls) {
        if (pull.state === 'OPEN' && typeof pull.url === 'string' && typeof pull.headRefOid === 'string') heads.set(pull.url, pull.headRefOid)
      }
      const previous = this.evidence.get(repo)?.heads
      if (heads.size) this.evidence.set(repo, { at: now, heads })
      else this.evidence.delete(repo)
      this.scheduleExpiry()
      if ((previous?.size ?? 0) !== heads.size || [...heads].some(([url, head]) => previous?.get(url) !== head)) {
        evidenceDirty = true
      }
      const index = indexPulls(pulls)
      if (this.settleItems(want.items, pulls, index, emitClosed)) changed = true
      this.settleReviews(want.reviewed, index, emitClosed)
    }
    if (evidenceDirty && generation === this.generation && !this.isClosed) this.options.evidenceChanged?.()
    if (changed && generation === this.generation && !this.isClosed) await Promise.resolve(this.options.changed()).catch((error: unknown) => this.options.log?.(`Merged pull requests: reading hobkin again failed: ${error instanceof Error ? error.message : String(error)}`))
  }

  private async cachedOriginRepo(folder: string): Promise<string | null> {
    const configStat = statSync(join(folder, '.git', 'config'), { throwIfNoEntry: false })
    const stamp = configStat ? `${configStat.dev}:${configStat.ino}:${configStat.size}:${configStat.mtimeMs}` : null
    const cached = this.originCache.get(folder)
    if (cached && stamp !== null && cached.stamp === stamp) return cached.repo
    const repo = await originRepo(folder)
    if (stamp !== null) this.originCache.set(folder, { stamp, repo })
    return repo
  }

  /** What waits on each GitHub repository: finished changes by project, and reviewed pull requests. */
  private async wants(): Promise<Map<string, { items: { slug: string; id: string }[]; reviewed: ReviewedPull[] }>> {
    const wants = new Map<string, { items: { slug: string; id: string }[]; reviewed: ReviewedPull[] }>()
    const of = (repo: string) => {
      let found = wants.get(repo)
      if (!found) wants.set(repo, (found = { items: [], reviewed: [] }))
      return found
    }
    for (const pull of this.options.reviewed()) if (!pull.host) of(`${pull.owner}/${pull.repo}`.toLowerCase()).reviewed.push(pull)
    let data: string
    try {
      data = this.options.data()
    } catch {
      return wants
    }
    const repoOf = this.options.repoOf ?? ((folder: string) => this.cachedOriginRepo(folder))
    const pending: { slug: string; folder: string; waiting: Item[] }[] = []
    for (const project of readProjects(data)) {
      if (project.state !== 'chosen') continue
      const waiting = (readItems(data, project.slug) as Item[]).filter((item) => FINISHED.includes(item.state))
      if (!waiting.length) continue
      pending.push({ slug: project.slug, folder: project.path ?? paths(data, project.slug).clone, waiting })
    }
    const resolved = await Promise.all(pending.map((entry) => repoOf(entry.folder)))
    for (let i = 0; i < pending.length; i++) {
      const repo = resolved[i]
      if (!repo) continue
      const { slug, waiting } = pending[i]!
      const slot = of(repo)
      for (let j = 0; j < waiting.length; j++) slot.items.push({ slug, id: waiting[j]!.id })
    }
    return wants
  }

  private async pullsOf(repo: string): Promise<SurveyPull[]> {
    const text = await ghText(this.options.gh, ['pr', 'list', '--repo', repo, '--state', 'all', '--limit', String(MOST_PULLS), '--json', FIELDS])
    const list = JSON.parse(text) as unknown
    if (!Array.isArray(list)) throw new Error('gh answered with something that is not a list.')
    return list as SurveyPull[]
  }

  /** Merged ones are closed as hobkin closes a merge from a card, closed ones as its survey does. Says whether any item changed. */
  private settleItems(
    wanted: { slug: string; id: string }[],
    pulls: SurveyPull[],
    index: PullIndex,
    emitClosed: (pull: { repo: string; number: number; url: string }) => void,
  ): boolean {
    if (!wanted.length) return false
    let changed = false
    const bySlug = new Map<string, string[]>()
    for (let i = 0; i < wanted.length; i++) {
      const { slug, id } = wanted[i]!
      let ids = bySlug.get(slug)
      if (!ids) {
        ids = []
        bySlug.set(slug, ids)
      }
      ids.push(id)
    }
    for (const [slug, ids] of bySlug) {
      let data: string
      let itemsById: Map<string, Item>
      try {
        data = this.options.data()
        // Read once per slug: items may have merged from a card, or gone back to work, while GitHub was asked.
        itemsById = new Map<string, Item>()
        for (const known of readItems(data, slug) as Item[]) {
          if (!itemsById.has(known.id)) itemsById.set(known.id, known)
        }
      } catch (error) {
        for (const id of ids) {
          this.options.log?.(`Merged pull requests: ${slug}/${id}: ${error instanceof Error ? error.message : String(error)}`)
        }
        continue
      }
      for (const id of ids) {
        try {
          const item = itemsById.get(id)
          if (!item || !FINISHED.includes(item.state)) continue
          const pull = pullOfIndexed(item, pulls, index)
          if (pull?.state === 'MERGED') {
            closeMergedPull(data, slug, item, pull)
          } else if (pull && pull.state !== 'OPEN' && item.state === 'pr') {
            // The user closes a PR to keep its work as a local branch for review: nothing is declined, and the branch stays the record.
            const branch = typeof item.branch === 'string' && item.branch ? item.branch : (pull.headRefName ?? null)
            updateItem(data, slug, id, { state: 'branch', pr: null, closedPr: pull.url, branch })
          } else continue
          changed = true
          if (pull.url && pull.number != null) emitClosed({ repo: urlRepo(pull.url), number: pull.number, url: pull.url })
        } catch (error) {
          this.options.log?.(`Merged pull requests: ${slug}/${id}: ${error instanceof Error ? error.message : String(error)}`)
        }
      }
    }
    return changed
  }

  private settleReviews(
    reviewed: ReviewedPull[],
    index: PullIndex,
    emitClosed: (pull: { repo: string; number: number; url: string }) => void,
  ): void {
    for (const target of reviewed) {
      const pull = index.byNumber.get(target.number)
      if (!pull?.state || pull.state === 'OPEN') continue
      try {
        this.options.retire(target)
        if (pull.url) emitClosed({ repo: urlRepo(pull.url), number: target.number, url: pull.url })
      } catch (error) {
        this.options.log?.(`Merged pull requests: ${target.owner}/${target.repo}#${target.number}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
  }
}

const urlRepo = (url: string) => /github\.com\/([^/]+\/[^/]+)\/pull\//i.exec(url)?.[1] ?? ''
