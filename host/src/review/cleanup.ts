/**
 * Cleaning up the reviews the home keeps (spec 058, A9). Of each change, the review at the commit the change is at stays
 * whole, and so does the next newest by when it was built; an older one keeps its change review's summary, progress and
 * usage, which the numbers read, and loses its review, its files, its meta and the change review's other known files. A
 * change hobkin closed or merged loses all of that once nothing of it was written for thirty days. A review tree the host
 * moved aside as broken goes after seven days, through git when git still has it, and only when git removes it without
 * losing anything: one with changes or untracked files, or locked, is left and the log says git's reason. Nothing being
 * built, or read in the last day, is touched. It never follows a link, never leaves the home's reviews and review-trees folders, and leaves
 * anything it does not know. Notes, the record of what landed, a merge asked for, the record of agents sent back and
 * every summary always stay. Remove on a row stays the user's own delete. Each run says what it removed, so the host's
 * log keeps the list; a look removes nothing and says what a run would.
 */
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { lstat, readdir, readFile, realpath, rm } from 'node:fs/promises'
import { join, relative, sep } from 'node:path'
import { targetOfReviewFolder, type ReviewTarget } from '#shared/review/ids.ts'

/** How many of a change's reviews stay whole: the one at its commit, and the newest built besides. */
export const KEPT_WHOLE = 2
/** How long a closed change's reviews stay whole after the last time anything of them was written. */
export const CLOSED_KEPT_MS = 30 * 24 * 60 * 60 * 1000
/** How long a broken review tree, moved aside, is kept. */
export const BROKEN_KEPT_MS = 7 * 24 * 60 * 60 * 1000
/** A review read this recently is in use, and left whole. */
export const READ_KEPT_MS = 24 * 60 * 60 * 1000

/** A reviewed commit's own files of a review folder: its review, its files and its meta. */
const HEAD_FILE = /^(review|files|meta)-([0-9a-f]{12})\.json$/
/** The change review's files that go with an old review: what it was told and found. Anything else in there stays. */
const HEAVY_IN_CHANGE_REVIEW = new Set(['graph.json', 'units.json', 'story.md', 'story-words.json', 'blind-check.json', 'triage.json', 'risk-events.jsonl', 'rejected-events.json'])
/** The name the host gives a tree it moves aside (`readyReviewTree`): the tree's, then the time it broke. */
const BROKEN_TREE = /^.+-broken-(\d{4}-\d{2}-\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z$/

/** A regular file or folder at a path, never what a link points to; null for anything else. */
async function kindAt(path: string): Promise<'file' | 'folder' | null> {
  const stat = await lstat(path).catch(error => { if (error.code === 'ENOENT') return null; throw error })
  return stat?.isDirectory() ? 'folder' : stat?.isFile() ? 'file' : null
}

const entriesOf = async (path: string): Promise<string[]> => (await kindAt(path)) === 'folder' ? readdir(path) : []

/** Only read a change-review folder through regular directories. */
async function assessmentAt(folder: string, head: string) {
  const parent = join(folder, 'change-review')
  const path = join(parent, head)
  return (await kindAt(parent)) === 'folder' && (await kindAt(path)) === 'folder' ? path : null
}

async function builtAt(folder: string, head: string, assessment: string | null): Promise<number> {
  const read = async (path: string, field: string) => {
    if (await kindAt(path) !== 'file') return Number.NaN
    return Date.parse(String((JSON.parse(await readFile(path, 'utf8')) as Record<string, unknown>)[field] ?? ''))
  }
  const finished = assessment ? await read(join(assessment, 'summary.json'), 'at') : null
  if (finished != null && Number.isFinite(finished)) return finished
  const prepared = await read(join(folder, `meta-${head}.json`), 'preparedAt')
  return Number.isFinite(prepared) ? prepared : 0
}

async function headsOf(folder: string) {
  const heads = new Set<string>()
  for (const name of await entriesOf(folder)) {
    const head = HEAD_FILE.exec(name)?.[2]
    if (head && await kindAt(join(folder, name)) === 'file') heads.add(head)
  }
  for (const head of await entriesOf(join(folder, 'change-review'))) if (/^[0-9a-f]{12}$/.test(head) && await assessmentAt(folder, head)) heads.add(head)
  const done: { head: string; at: number }[] = []
  for (const head of heads) {
    const assessment = await assessmentAt(folder, head)
    if (assessment && await kindAt(join(assessment, 'progress.json')) === 'file' && await kindAt(join(assessment, 'summary.json')) !== 'file') continue
    done.push({ head, at: await builtAt(folder, head, assessment) })
  }
  return done.sort((a, b) => b.at - a.at || b.head.localeCompare(a.head)).map(entry => entry.head)
}

async function heavyFilesOf(folder: string, head: string): Promise<string[]> {
  const own = ['review', 'files', 'meta'].map(kind => join(folder, `${kind}-${head}.json`))
  const assessment = await assessmentAt(folder, head)
  if (assessment) for (const name of await entriesOf(assessment)) if (HEAVY_IN_CHANGE_REVIEW.has(name)) own.push(join(assessment, name))
  return own
}

async function lastWritten(folder: string): Promise<number> {
  let newest = 0
  for (const name of await entriesOf(folder)) {
    const child = join(folder, name)
    const stat = await lstat(child)
    if (stat.isDirectory()) newest = Math.max(newest, await lastWritten(child))
    else if (stat.isFile()) newest = Math.max(newest, stat.mtimeMs)
  }
  return newest
}

const git = promisify(execFile)
const GIT_ENV = { ...process.env, GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0' }

/** A plain folder with no .git is unregistered. If a git marker is ambiguous, keep the tree. */
async function registeredIn(tree: string): Promise<{ repo: string; locked: boolean } | null> {
  const dotGit = join(tree, '.git')
  const stat = await lstat(dotGit).catch(error => { if (error.code === 'ENOENT') return null; throw error })
  if (!stat) return null
  if (!stat.isFile()) throw Error('not a plain linked-worktree marker')
  const gitdir = /^gitdir:\s*(.+)$/m.exec(await readFile(dotGit, 'utf8'))?.[1]?.trim()
  const at = gitdir?.lastIndexOf(`${sep}.git${sep}worktrees${sep}`) ?? -1
  if (!gitdir || at < 0) throw Error('unrecognized worktree marker')
  const repo = gitdir.slice(0, at)
  const { stdout } = await git('git', ['-C', repo, 'worktree', 'list', '--porcelain', '-z'], { encoding: 'utf8', timeout: 30_000, env: GIT_ENV })
  const real = await realpath(tree)
  const block = stdout.split('\0\0').find(lines => [tree, real].includes(lines.split('\0')[0]?.slice('worktree '.length) ?? ''))
  if (!block) {
    // Moving a broken tree aside and pruning it leaves a pointer to a vanished registration.
    const marker = await lstat(gitdir).catch(error => { if (error.code === 'ENOENT') return null; throw error })
    if (!marker) return null
    throw Error('the repository does not list the marked worktree at this path')
  }
  return { repo, locked: block.split('\0').some(line => line === 'locked' || line.startsWith('locked ')) }
}

/** What git says when a command fails, in a line. */
function gitSaid(error: unknown): string {
  const stderr = (error as { stderr?: unknown }).stderr
  const said = (typeof stderr === 'string' ? stderr : Buffer.isBuffer(stderr) ? stderr.toString('utf8') : '').trim().replace(/\s+/g, ' ')
  return said || (error instanceof Error ? error.message : String(error))
}

/**
 * Why git would not remove a tree without its force: it is locked, or holds changes or files git does not track. Null
 * when it would. Asked of git, and nothing is changed, so a look can say it too.
 */
async function refusalOf(tree: string, locked: boolean): Promise<string | null> {
  if (locked) return 'it is locked'
  const { stdout } = await git('git', ['-C', tree, 'status', '--porcelain', '--untracked-files=all'], { encoding: 'utf8', timeout: 30_000, env: GIT_ENV })
  const changes = stdout.trim()
  return changes ? `it holds changes or untracked files (${changes.split('\n').length})` : null
}

export interface CleanUp {
  root: string
  now: number
  /** Whether hobkin closed or merged a change, or no longer has it. */
  closed: (target: ReviewTarget) => boolean | Promise<boolean>
  /** The commit a change is at now, whose review always stays whole. */
  headOf?: (target: ReviewTarget) => string | null | Promise<string | null>
  /** Whether a review was opened or read in the last day: then it is left whole. */
  readRecently?: (target: ReviewTarget) => boolean | Promise<boolean>
  /** Remove nothing, and answer what a run would remove. */
  look?: boolean
  /** Where it says what it left, and why: a tree git would not remove. */
  say?: (line: string) => void
}

/**
 * Removes what the home no longer needs, and answers every path it removed. Nothing is removed on a doubt: what cannot
 * be read, is a link, or lies outside the home's reviews and review-trees folders is left as it is.
 */
export async function cleanUp({ root, now, closed, headOf = () => null, readRecently = () => false, look = false, say }: CleanUp): Promise<string[]> {
  const removed: string[] = []
  const reviews = join(root, 'client', 'reviews')
  const trees = join(root, 'client', 'review-trees')
  /** Only a path that really is inside one of the two folders, through no link. */
  const inside = async (path: string, under: string) => {
    if (await kindAt(join(root, 'client')) !== 'folder' || await kindAt(under) !== 'folder') return false
    const [real, parent] = await Promise.all([realpath(path), realpath(under)])
    return real.startsWith(`${parent}${sep}`) && real === join(parent, relative(under, path))
  }
  const remove = async (path: string, under: string, expected: 'file' | 'folder') => {
    if (await kindAt(path) !== expected || !await inside(path, under)) return
    if (!look) await rm(path, { force: true, recursive: expected === 'folder' })
    removed.push(path)
  }
  if (await kindAt(join(root, 'client')) !== 'folder') return removed
  for (const name of await entriesOf(reviews)) {
    const target = targetOfReviewFolder(name)
    const folder = join(reviews, name)
    if (!target || await kindAt(folder) !== 'folder') continue
    try {
      if (await readRecently(target)) continue
      const heads = await headsOf(folder)
      const done = target.kind === 'change' && await closed(target) && now - await lastWritten(folder) >= CLOSED_KEPT_MS
      const current = (await headOf(target))?.slice(0, 12)
      const kept = done ? [] : [...(current && heads.includes(current) ? [current] : []), ...heads.filter(head => head !== current)].slice(0, KEPT_WHOLE)
      for (const head of heads.filter(entry => !kept.includes(entry))) {
        const paths = await heavyFilesOf(folder, head)
        if (await readRecently(target)) break
        for (const path of paths) await remove(path, reviews, 'file')
      }
    } catch (error) {
      say?.(`Reviews: cleaning up left ${folder}: ${gitSaid(error)}`)
    }
  }

  for (const name of await entriesOf(trees)) {
    const path = join(trees, name)
    const said = BROKEN_TREE.exec(name)
    if (!said || await kindAt(path) !== 'folder' || !await inside(path, trees)) continue
    const brokeAt = Date.parse(`${said[1]}T${said[2]}:${said[3]}:${said[4]}.${said[5]}Z`)
    if (!Number.isFinite(brokeAt) || now - brokeAt < BROKEN_KEPT_MS) continue
    try {
      // One git still has goes through git, so its repository forgets it, and never with force: what git would not
      // throw away stays. One git has none of is a folder.
      const registered = await registeredIn(path)
      if (!registered) {
        await remove(path, trees, 'folder')
        continue
      }
      const refused = await refusalOf(path, registered.locked)
      if (refused) {
        say?.(`Reviews: cleaning up left ${path}: git would not remove it: ${refused}.`)
        continue
      }
      try {
        if (!look) await git('git', ['-C', registered.repo, 'worktree', 'remove', path], { timeout: 60_000, env: GIT_ENV })
        removed.push(path)
      } catch (error) {
        say?.(`Reviews: cleaning up left ${path}: git would not remove it: ${gitSaid(error)}`)
      }
    } catch (error) {
      // Git could not tell: left as it is.
      say?.(`Reviews: cleaning up left ${path}: git could not say whether it still has it: ${gitSaid(error)}`)
    }
  }
  return removed
}
