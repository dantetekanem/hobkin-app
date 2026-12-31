/**
 * Prepared reviews, kept in the home as artifacts so a review opens at once and survives a restart:
 * `client/reviews/<folder>/` holds one review file and one files file per commit it was built from, and the
 * reviewer's notes, sent or not. A new commit makes a new review, and the old one stays where it is.
 */
import { randomUUID } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { copyFile, mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { reviewFolder, targetOfReviewFolder, type ReviewTarget } from '#shared/review/ids.ts'
import type { NoteDraft, NoteEntry } from '#shared/review/notes.ts'
import type { MergeAsked, PullOwner, ReviewStatus } from '#shared/review/status.ts'
import type { Review, ReviewFileContents } from '#shared/review/types.ts'
import { NO_RISK_RECORD, type RiskRecord } from './risk-fix.ts'

/** The reviewer's notes, sent and not, and the note they were writing. */
export interface NotesFile {
  entries: NoteEntry[]
  draft: NoteDraft | null
  /** Retained targets from distinct captured revisions; not exposed as a user's current draft. */
  drafts?: Record<string, NoteDraft>
  /** Host-only receipts keyed by the suggestion's range and content identity. */
  sentSuggestions?: Record<string, number>
}

/** How a review came to be. */
export interface ReviewMeta {
  /** As an ISO time. */
  preparedAt: string
  /** The agent with the change-review skill arranged its story, or the host did alone because no model was asked. */
  storyBy: 'agent' | 'host'
  /** How the host drew its graph, so a graph drawn by older rules is drawn again when someone asks for its review. */
  graph?: number
  /** Client version captured when this summary was generated. Missing on older reviews; never inferred later. */
  producerVersion?: string | null
  /** For a pull request: who opened it and whether it is the user's, as it was when the review was prepared. */
  owner?: PullOwner
  /** For a pull request: how far behind its base it was, and whether it conflicted, when the review read it. */
  code?: NonNullable<ReviewStatus['code']>
}

export interface Prepared {
  review: Review
  files: ReviewFileContents[]
  meta: ReviewMeta | null
}

/** A target's most recent review in the home, as a list shows it. */
export interface StoredReview {
  target: ReviewTarget
  /** When its file was written, in milliseconds. */
  at: number
  meta: ReviewMeta | null
  /** What it is about, from the review file; null when the file cannot be read. */
  change: { title: string; project: string; head: string; lines?: number } | null
}

/** A build that failed: the commit it was for, when, and why. Kept in the home, so a restart does not try it again at once. */
export interface BuildFailed {
  head: string | null
  at: string
  error: string
}

export interface PullObservation {
  /** A live head check can be newer than the integration's unchanged listing. */
  listedHead?: string
  head: string
  quietUntil: number
}

export interface ReviewStore {
  observedPull(target: ReviewTarget): PullObservation | null
  saveObservedPull(target: ReviewTarget, observation: PullObservation): void
  /** The review built from this commit, with its files, or null when there is none. */
  read(target: ReviewTarget, head: string, base?: string): Prepared | null
  /** The most recently prepared review of a target, whatever its commit. */
  latest(target: ReviewTarget): Prepared | null
  /** The most recently prepared review of a target without reading it: when it was written, in milliseconds, and how it came to be. */
  newest(target: ReviewTarget): { at: number; meta: ReviewMeta | null } | null
  /** A review was built from this commit. */
  has(target: ReviewTarget, head: string): boolean
  /** Every target with a review in the home, each with its most recent one. */
  list(): StoredReview[]
  /** Every target with a folder in the home, with a review in it or only what cleaning up kept, such as its summaries. */
  targets(): ReviewTarget[]
  /** Synchronous fixture writer. Live preparation and carry use writeAsync. */
  write(target: ReviewTarget, review: Review, files: ReviewFileContents[], meta?: ReviewMeta): void
  writeAsync(target: ReviewTarget, review: Review, files: ReviewFileContents[], meta?: ReviewMeta): Promise<void>
  notes(target: ReviewTarget): NotesFile
  saveNotes(target: ReviewTarget, notes: NotesFile, delivered?: { ids: readonly string[]; at: number }): void
  /** Takes everything of a target out of the home: every review built for it, its change reviews and its notes. */
  remove(target: ReviewTarget): Promise<void>
  /** The merge the user asked for that has not happened, kept in the home so it outlives a restart. Null when there is none. */
  mergeAsked(target: ReviewTarget): MergeAsked | null
  saveMergeAsked(target: ReviewTarget, asked: MergeAsked | null): void
  explicitMergeHead(target: ReviewTarget): string | null
  saveExplicitMergeHead(target: ReviewTarget, head: string): void
  /** When the user's yes merged it, as an ISO time, or null. A merged review is kept and leaves the list of reviews. */
  landedAt(target: ReviewTarget): string | null
  saveLanded(target: ReviewTarget, at: string | null): void
  /** What Hobkin did about the change's risky answers: the agents it sent back, the commits the user answered, and whether it waits on them. */
  riskFix(target: ReviewTarget): RiskRecord
  saveRiskFix(target: ReviewTarget, record: RiskRecord): void
  /** The last build of a target that failed, or null. */
  buildFailed(target: ReviewTarget): BuildFailed | null
  saveBuildFailed(target: ReviewTarget, failed: BuildFailed | null): void
  /** When the user last opened or read a target's review, as an ISO time, kept so cleaning up knows it after a restart. */
  readAt(target: ReviewTarget): Promise<string | null>
  saveReadAt(target: ReviewTarget, at: string): void
  /** Cleaning up took its reviews: a change review's summary is kept, and no review is left to open. */
  cleanedUp(target: ReviewTarget): boolean
}

const short = (head: string) => head.slice(0, 12)
const commit = /^[0-9a-f]{40}$/
const historyAt = (folder: string, base: string, head: string) => join(folder, 'history', `${base}..${head}`)
const NO_NOTES: NotesFile = { entries: [], draft: null }

/** Written in full to a file beside it, then put in place, so a reader never sees half a file. */
function writeWhole(file: string, text: string) {
  const next = `${file}.${process.pid}.next`
  writeFileSync(next, text, { mode: 0o600 })
  renameSync(next, file)
}

function readJson<Value>(file: string): Value | null {
  try {
    return JSON.parse(readFileSync(file, 'utf8')) as Value
  } catch {
    return null
  }
}

/** What a review file says it is about, or null when the file lacks any of it. */
function aboutChange(change: Review['change'] | undefined): StoredReview['change'] {
  if (!change) return null
  if (typeof change.title !== 'string' || typeof change.project !== 'string' || typeof change.head !== 'string') return null
  const lines = Number.isFinite(change.additions) && Number.isFinite(change.deletions) ? { lines: change.additions + change.deletions } : {}
  return { title: change.title, project: change.project, head: change.head, ...lines }
}

export function reviewStore(root: string): ReviewStore {
  const reviews = join(root, 'client', 'reviews')
  const folderOf = (target: ReviewTarget) => join(reviews, reviewFolder(target))
  /** What each review file is about, read once for each time it was written, as a list is asked for often. */
  const about = new Map<string, { at: number; change: StoredReview['change'] }>()
  // During a base change the old graph and its file sides remain a pair: synchronous opens use the
  // completed archive until all three replacements are committed. Do not expose half the new range.
  const serving = new Map<string, string>()
  const sourceFolder = (folder: string, name: string) => serving.get(join(folder, name)) ?? folder
  const readAt = (folder: string, name: string): Prepared | null => {
    folder = sourceFolder(folder, name)
    const review = readJson<Review>(join(folder, `review-${name}.json`))
    const files = readJson<ReviewFileContents[]>(join(folder, `files-${name}.json`))
    return review && files ? { review, files, meta: readJson<ReviewMeta>(join(folder, `meta-${name}.json`)) } : null
  }
  const newestIn = (folder: string) => {
    if (!existsSync(folder)) return null
    return (
      readdirSync(folder)
        .filter((name) => /^review-[0-9a-f]{12}\.json$/.test(name))
        .map((name) => ({ name: name.slice('review-'.length, -'.json'.length), at: statSync(join(folder, name)).mtimeMs }))
        .sort((a, b) => b.at - a.at)[0] ?? null
    )
  }

  return {
    read(target, head, base) {
      if (!commit.test(head) || (base !== undefined && !commit.test(base))) return null
      const folder = folderOf(target)
      const current = readAt(folder, short(head))
      if (!base || current?.review.change.base === base) return current?.review.change.head === head ? current : null
      const archived = readAt(historyAt(folder, base, head), short(head))
      return archived?.review.change.base === base && archived.review.change.head === head ? archived : null
    },
    latest(target) {
      const folder = folderOf(target)
      const newest = newestIn(folder)
      return newest ? readAt(folder, newest.name) : null
    },
    newest(target) {
      const folder = folderOf(target)
      const newest = newestIn(folder)
      return newest ? { at: newest.at, meta: readJson<ReviewMeta>(join(sourceFolder(folder, newest.name), `meta-${newest.name}.json`)) } : null
    },
    has: (target, head) => existsSync(join(folderOf(target), `review-${short(head)}.json`)),
    list() {
      if (!existsSync(reviews)) return []
      return readdirSync(reviews).flatMap((name): StoredReview[] => {
        const target = targetOfReviewFolder(name)
        const folder = join(reviews, name)
        const newest = target && statSync(folder, { throwIfNoEntry: false })?.isDirectory() ? newestIn(folder) : null
        if (!target || !newest) return []
        const source = sourceFolder(folder, newest.name)
        const file = join(source, `review-${newest.name}.json`)
        let known = about.get(file)
        if (known?.at !== newest.at) {
          known = { at: newest.at, change: aboutChange(readJson<Review>(file)?.change) }
          about.set(file, known)
        }
        return [{ target, at: newest.at, meta: readJson<ReviewMeta>(join(source, `meta-${newest.name}.json`)), change: known.change }]
      })
    },
    targets() {
      if (!existsSync(reviews)) return []
      return readdirSync(reviews).flatMap((name) => {
        const target = targetOfReviewFolder(name)
        return target && statSync(join(reviews, name), { throwIfNoEntry: false })?.isDirectory() ? [target] : []
      })
    },
    write(target, review, files, meta) {
      const folder = folderOf(target)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const { head, base } = review.change
      const previous = readJson<Review>(join(folder, `review-${short(head)}.json`))?.change
      if (previous?.head === head && commit.test(head) && commit.test(previous.base) && previous.base !== base) {
        const archive = historyAt(folder, previous.base, head)
        mkdirSync(archive, { recursive: true, mode: 0o700 })
        for (const prefix of ['files', 'meta', 'review']) {
          const name = `${prefix}-${short(head)}.json`
          if (existsSync(join(folder, name))) copyFileSync(join(folder, name), join(archive, name))
        }
      }
      // The files first: a review is never on disk without what it points into.
      writeWhole(join(folder, `files-${short(review.change.head)}.json`), JSON.stringify(files))
      if (meta) writeWhole(join(folder, `meta-${short(review.change.head)}.json`), JSON.stringify(meta))
      writeWhole(join(folder, `review-${short(review.change.head)}.json`), JSON.stringify(review))
    },
    async writeAsync(target, review, files, meta) {
      const folder = folderOf(target)
      const { head, base } = review.change
      const name = (prefix: string) => `${prefix}-${short(head)}.json`
      await mkdir(folder, { recursive: true, mode: 0o700 })
      const key = join(folder, short(head))
      const prior = serving.get(key) ?? folder
      const previous = await readFile(join(prior, name('review')), 'utf8').then(text => (JSON.parse(text) as Review).change, error => {
        if (error.code !== 'ENOENT') throw error
        return undefined
      })
      if (prior === folder && previous?.head === head && commit.test(head) && commit.test(previous.base) && previous.base !== base) {
        const archive = historyAt(folder, previous.base, head)
        await mkdir(archive, { recursive: true, mode: 0o700 })
        for (const prefix of ['files', 'meta', 'review']) {
          await copyFile(join(folder, name(prefix)), join(archive, name(prefix))).catch(error => {
            if (prefix !== 'meta' || error.code !== 'ENOENT') throw error
          })
        }
        serving.set(key, archive)
      }
      const put = async (prefix: string, value: unknown) => {
        const file = join(folder, name(prefix))
        const next = `${file}.${process.pid}.next`
        await writeFile(next, JSON.stringify(value), { mode: 0o600 })
        await rename(next, file)
      }
      await put('files', files)
      if (meta) await put('meta', meta)
      await put('review', review)
      // Only after successful publication: a failure leaves the intact archive serving its range.
      serving.delete(key)
    },
    notes(target) {
      const saved = readJson<Partial<NotesFile>>(join(folderOf(target), 'notes.json'))
      if (!saved) return NO_NOTES
      return {
        entries: Array.isArray(saved.entries) ? saved.entries : [],
        draft: saved.draft ?? null,
        ...(saved.drafts && typeof saved.drafts === 'object' ? { drafts: saved.drafts } : {}),
        ...(saved.sentSuggestions && typeof saved.sentSuggestions === 'object' ? { sentSuggestions: saved.sentSuggestions } : {}),
      }
    },
    saveNotes(target, { entries, draft, drafts }, delivered) {
      const folder = folderOf(target)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      const file = join(folder, 'notes.json')
      const old = readJson<Partial<NotesFile>>(file)
      const retained = drafts ?? old?.drafts
      // Keep both kinds of receipt in the same atomic replacement. A window cannot add or erase a delivery.
      const sent = { ...old?.sentSuggestions }
      if (delivered) for (const id of delivered.ids) sent[id] = delivered.at
      writeWhole(file, JSON.stringify({ entries, draft, ...(retained ? { drafts: retained } : {}), ...(Object.keys(sent).length ? { sentSuggestions: sent } : {}) }))
    },
    mergeAsked(target) {
      const saved = readJson<Partial<MergeAsked>>(join(folderOf(target), 'merge-asked.json'))
      if (!saved?.at || (saved.state !== 'merging' && saved.state !== 'waiting' && saved.state !== 'failed')) return null
      const said = (value: unknown) => (typeof value === 'string' && value ? value : undefined)
      const [why, message, confirm, hobkin] = [said(saved.why), said(saved.message), said(saved.confirm), said(saved.hobkin)]
      const phase = saved.phase === 'queued' || saved.phase === 'merging' || saved.phase === 'fixing' ? saved.phase : undefined
      const ahead = typeof saved.ahead === 'number' && Number.isSafeInteger(saved.ahead) && saved.ahead >= 0 ? saved.ahead : undefined
      return {
        at: saved.at,
        state: saved.state,
        ...(phase ? { phase } : {}),
        ...(ahead !== undefined ? { ahead } : {}),
        ...(hobkin ? { hobkin } : {}),
        ...(why ? { why } : {}),
        ...(message ? { message } : {}),
        ...(confirm ? { confirm } : {}),
      }
    },
    saveMergeAsked(target, asked) {
      const folder = folderOf(target)
      if (!asked) return rmSync(join(folder, 'merge-asked.json'), { force: true })
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'merge-asked.json'), JSON.stringify(asked))
    },
    explicitMergeHead(target) {
      const saved = readJson<{ head?: string }>(join(folderOf(target), 'explicit-merge-head.json'))
      return typeof saved?.head === 'string' && /^[0-9a-f]{40}$/.test(saved.head) ? saved.head : null
    },
    saveExplicitMergeHead(target, head) {
      const folder = folderOf(target)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'explicit-merge-head.json'), JSON.stringify({ head }))
    },
    observedPull(target) {
      const saved = readJson<PullObservation>(join(folderOf(target), 'observed-pull.json'))
      return saved && typeof saved.head === 'string' && Number.isFinite(saved.quietUntil) ? saved : null
    },
    saveObservedPull(target, observation) {
      const folder = folderOf(target)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'observed-pull.json'), JSON.stringify(observation))
    },
    buildFailed(target) {
      const saved = readJson<Partial<BuildFailed>>(join(folderOf(target), 'build-failed.json'))
      const head = typeof saved?.head === 'string' && /^[0-9a-f]{40}$/.test(saved.head) ? saved.head : null
      if (typeof saved?.at !== 'string' || !Number.isFinite(Date.parse(saved.at))) return null
      return { head, at: saved.at, error: typeof saved.error === 'string' ? saved.error : '' }
    },
    saveBuildFailed(target, failed) {
      const folder = folderOf(target)
      if (!failed) return rmSync(join(folder, 'build-failed.json'), { force: true })
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'build-failed.json'), JSON.stringify(failed))
    },
    async readAt(target) {
      const text = await readFile(join(folderOf(target), 'read.json'), 'utf8').catch(error => {
        if (error.code !== 'ENOENT') throw error
        return null
      })
      if (text === null) return null
      const { at } = JSON.parse(text) as { at?: string }
      if (typeof at !== 'string' || !Number.isFinite(Date.parse(at))) throw Error('Invalid last-read record')
      return at
    },
    saveReadAt(target, at) {
      const folder = folderOf(target)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'read.json'), JSON.stringify({ at }))
    },
    cleanedUp(target) {
      const folder = folderOf(target)
      if (newestIn(folder)) return false
      const heads = join(folder, 'change-review')
      return existsSync(heads) && readdirSync(heads).some((head) => existsSync(join(heads, head, 'summary.json')))
    },
    landedAt(target) {
      return readJson<{ at?: string }>(join(folderOf(target), 'landed.json'))?.at ?? null
    },
    saveLanded(target, at) {
      const folder = folderOf(target)
      if (!at) return rmSync(join(folder, 'landed.json'), { force: true })
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'landed.json'), JSON.stringify({ at }))
    },
    riskFix(target) {
      const saved = readJson<Partial<RiskRecord>>(join(folderOf(target), 'risk-fix.json'))
      if (!saved) return NO_RISK_RECORD
      const heads = (list: unknown) => (Array.isArray(list) ? list.filter((head): head is string => typeof head === 'string') : [])
      const rounds = Array.isArray(saved.rounds) ? saved.rounds.filter((round) => typeof round?.head === 'string' && typeof round.at === 'string') : []
      const waiting = typeof saved.waiting?.head === 'string' ? saved.waiting : null
      return { rounds, answered: heads(saved.answered), waiting }
    },
    saveRiskFix(target, record) {
      const folder = folderOf(target)
      mkdirSync(folder, { recursive: true, mode: 0o700 })
      writeWhole(join(folder, 'risk-fix.json'), JSON.stringify(record))
    },
    async remove(target) {
      const folder = folderOf(target)
      // Detach the exact directory before yielding to a potentially long recursive delete. A later
      // write to this review name cannot be caught by the delete, nor can a reader see a partial tree.
      const dropped = join(reviews, `.removing-${randomUUID()}`)
      try { await rename(folder, dropped) } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return
        throw error
      }
      for (const map of [about, serving]) for (const file of map.keys()) if (file.startsWith(`${folder}/`)) map.delete(file)
      await rm(dropped, { recursive: true, force: true })
    },
  }
}
