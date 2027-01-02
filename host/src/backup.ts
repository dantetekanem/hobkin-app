import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs, { chmodSync, closeSync, existsSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readlinkSync, readSync, realpathSync, rmdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, relative, resolve, isAbsolute } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { BACKUP_CADENCES, BACKUP_LIMIT_MAX, BACKUP_NAME, BACKUP_SAFETY_KEPT, DEFAULT_BACKUP_CONFIG, type BackupCadence, type BackupConfig, type BackupEntry, type BackupState, type BackupStray } from '#shared/backup/types.ts'

/**
 * Local backup of Hobkin's own records in the home: its conversations, routines, reports, notes, decisions, the work
 * queue and its settings, in one timestamped .zip, kept outside the home so a backup never contains the backups
 * before it.
 *
 * A backup taken while Hobkin writes is best-effort: the files are read one after another, so it can mix a moment's
 * old and new state, and a file that goes away or cannot be read is skipped and told. Nothing freezes the home. Each
 * SQLite store is the exception: SQLite copies it whole first, so a checkpoint while zip reads cannot tear it.
 *
 * Left out of an archive, because they describe the process running now and would break the next start if restored:
 * `runtime.lock` (Hobkin's lock) and `client/host.json` (this host's pid, port and token).
 *
 * Left out too, because they are not Hobkin's records (the user, 2026-11-13: "i said only hobkin data"; a first backup
 * of the whole home was 5.4 GB, most of it installed dependencies): the working copies of projects and what agents
 * built in them, the clones Hobkin makes and every other git checkout, the checkouts a change review is made from, the artifacts and evidence a run leaves (its brief and its
 * report are records), the transcripts of agent runs, and the index that is built again from the notes.
 *
 * Left out as well is whatever Hobkin did not write (the user, 2026-11-21, of a 2.3 GB backup that held an agent's Linux
 * VM: "this should never be in the backup path"): at the home's root, in `runtime/`, in each project's folder in
 * `work/` and in each routine's folder in `checks/`, a backup takes only the names Hobkin and this client write there
 * by design, and anything else at those levels is left out with everything under it, whatever it is called, and told
 * with its size (see `OWN_AT_HOME`).
 *
 * `leftOut` is the one rule for all of it. A restore never moves, deletes or rolls back any of it, and never takes it
 * from an archive.
 */
// `worker.lock` is a compute pool worker's hold on its home (085-compute-pool).
const PROCESS_FILES = ['runtime.lock', 'runtime/lock-holder.json', 'client/host.json', 'worker.lock', 'config-write'] // config.mjs: SQLite edit lock, no configuration data
const NOT_RECORDS: readonly RegExp[] = [
  // Each project's working trees, the clone Hobkin makes of it when it has no folder on this Mac (their git data is in
  // it), its review checkouts and its release builds.
  /^work\/[^/]+\/(?:trees|repo|reviews|releases)$/,
  // What a project's runs left in `runs/`: the run's brief and its report, named by its id, are records; the rest is not.
  /^work\/[^/]+\/runs\/(?![0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(?:\.report)?\.md$)[^/]+$/,
  // The checkouts Change Review reads a change from, and the clones it makes of repositories with none on this Mac.
  /^client\/review-(?:trees|clones)$/,
  // Rebuildable Change Review caches (per-commit file copies, generated review bundles, graphs and histories). The
  // reviewer's own notes and review state (`notes.json`, `landed.json`, `read.json`, `merge-asked.json`, etc.) stay records.
  /^client\/reviews\/[^/]+\/(?:files-[^/]+\.json|review-[^/]+\.json|meta-[^/]+\.json|change-review|history)$/,
  // Remote authority belongs only to this Mac. Include earlier stores, staging files and DB sidecars;
  // onPurpose applies these same rules inside (even nested) migration snapshots and on restore.
  /^(?:(?:client|runtime)\/)?remote[-.](?:identity|trust|revocations|auth|credentials|voice)(?:$|[./-])/i,
  /^runtime\/remote(?:\.local-dev)?\.json(?:$|\.)/i,
  // Local Voice Mode credentials and private transcripts (including the former transcript directory).
  /^voice\.json(?:\.tmp\.\d+)?$/,
  /^(?:voice-sessions|client\/voice-transcripts)$/,
  // Files and videos the iPhone brought (remote/uploads.ts): up to 100 MB each, and the phone has them.
  /^phone-files$/,
  // A recording still on its way to a chat, or only being listened to (audio-notes.ts). One that was sent is a record.
  /^audio-notes\/\.(?:upload|preview)-[^/]+$/,
  // Raw Pi agent transcripts (one-shot jobs and durable Hobkin execution logs, which carry tool dumps, thinking and
  // screenshots). Durable Hobkin titles, asks, notes and replies stay records in `runtime/hobkin.sqlite`.
  /^(?:jobs|hobkins)$/,
  // The same of the subagents a leading agent spawned (swarm-restore.mjs), up to 32 MB each. What each was asked and did stays a
  // record in `runtime/swarm-history`, and one whose transcript is missing is told as one that cannot be started again.
  /^runtime\/swarm-sessions$/,
  // Downloaded tool binaries (Java JDK, TLAPS/Isabelle/Z3, `tla2tools.jar`, `agent-browser`), installed again when missing.
  /^tools$/,
  // Reproducible TLA+/TLAPS proof check runs and state graphs (specs live in each project's git repository).
  /^proofs$/,
  // The program that prints a report as a PDF (reports/export-pdf.ts), compiled again when it is missing.
  /^cache$/,
  // The search index over the notes, built again when it is missing.
  /^runtime\/\.qmd$/,
  // The compute pool's pairings, with the tokens its machines know, and its jobs (085-compute-pool): a restore pairs again
  // rather than carry the tokens.
  /^runtime\/pool$/,
  // The Macs agents may work on, each by its address and identity, and which of them the user lets agents use by themselves
  // (native-mac/registry.mjs): a restore pairs again too, and never gives back what the user took away.
  /^runtime\/native-mac$/,
  // A Ludicrous run's agent transcripts and logs, the unfinished project code Stop saved as patches, its tools and its check logs.
  // The run's record, its counts and its report stay records.
  /^ludicrous\/[^/]+\/(?:sessions|logs|unfinished|bin|tools|shells|locks|checks|leaders)$/,
  // What a run leaves beside its report, in the places Hobkin's runs leave it (handoffs, a project's folder and its pull
  // requests): `<name>-evidence`, `<name>.evidence`, `<name>-artifacts`, `<name>.artifacts`, `<name>-review-pack`,
  // `<name>.review-pack`. A folder of the user's named like that elsewhere, such as `memory/tax-evidence`, is a record.
  /^(?:runtime\/handoffs|work\/[^/]+|work\/[^/]+\/prs)\/[^/]+[-.](?:evidence|artifacts|review-pack)$/,
  // A project's check results by the content they ran on (098-check-evidence): read again from the code host, or run
  // again, when missing. Each names a git tree, so one carried over would still be true, but none is needed.
  /^work\/[^/]+\/evidence\.jsonl$/,
  // A project's property checks by commit and how long they take (work/verification/), run again when missing, and the SQLite
  // lock on what the user approved, which holds no data. The approvals are a record.
  /^work\/[^/]+\/(?:verification|verification-approvals\.lock\.sqlite)$/,
  // What Hobkin last found of a project's own tests and its way back on the default branch (work/bar.mjs), and at which commit. It
  // looks again when that is missing.
  /^work\/[^/]+\/bar\.json$/,
]

/**
 * What Hobkin and this client write by design at the home's root, in `runtime/`, in each project's folder and in each
 * routine's folder in `checks/`: there a backup takes these and nothing else, and `PROCESS_FILES` and `NOT_RECORDS`
 * still leave out what they name. Each name comes with the code that writes it, in Hobkin's `src/cli/` or this client's
 * `host/src/`. A name the code joins at those levels that is not here fails `host/test/backup-guard.test.ts`, so it is
 * decided before a backup drops it.
 */
type Names = readonly (string | RegExp)[]

const OWN_AT_HOME: Names = [
  'skills', // skills-extension.mjs: the skills the user picked, one folder or a link to one each
  'ui-settings.json', // host/src/ui-settings-file.ts: the window's preferences, which the user can edit as JSON
  'AGENTS.md', // directions.mjs; host/src/directions.ts
  'answers.jsonl', // questions.mjs
  'audio-notes', // host/src/audio-notes.ts: what the user recorded and sent in a chat, kept nowhere else
  'canvas', // canvas.mjs; host/src/canvases.ts
  'checks', // checks.mjs, holds.mjs, memory.mjs
  'client', // this client: host-file.ts, slash.ts, reminders.ts, review/, pi/node.ts and the rest
  'config.json', // config.mjs, settings.mjs
  'decisions.jsonl', // decisions.mjs
  'dreams', // dream.mjs, dream/: dream consolidation journals, micro-dream candidates, and recalibration briefs
  'feedback', // feedback/outbox.mjs
  'imported', // history.mjs, delivery.mjs, pi-session.mjs: what `hobkin import` brought
  'links', // link.mjs: the web pages an agent showed as cards, with their pictures and the agent's own words
  'ludicrous', // ludicrous/run.mjs, ludicrous/compile.mjs: each Ludicrous run's record, counts and report, and which run is the page's
  'memory.md', // memory.mjs
  'memories', // memories.mjs: one memory a file, with its `private/` and `forgotten/` folders and `changes.jsonl`
  'migration', // migration/journal.mjs: a migration's journal and its data
  'active.json', // migration/admission.mjs: which migrated data is the home's
  'notes', // pi-session.mjs, memory-index.mjs
  'profile.json', // profile.mjs
  'reports', // reports.mjs
  'resources', // resource-use.mjs
  'reviews', // patterns.mjs
  'routines', // schedules.mjs
  'schedules', // schedules.mjs: the routines' old folder, a link to `routines` once they move
  'runtime', // runtime.mjs
  'sessions', // pi-session.mjs, main-session-child.mjs
  'setup.json', // setup-facts.mjs
  'telemetry', // telemetry/sender.mjs
  'widgets', // widgets.mjs: Home's board, the scripts its widgets run and what each showed last
  'work', // work/store.mjs
  // No code writes it: a dated copy of `AGENTS.md`, taken as a file at the root until someone decides.
  /^AGENTS\.before-\d{4}-\d\d-\d\d\.md$/,
]
const OWN_IN_RUNTIME: Names = [
  'action-item-dismissals.jsonl', // action-dismissal.mjs: the Action Items the user dismissed or answered, and how each answer ended
  'agent-schedules.json', // agent-schedule-runner.mjs: the schedules agents keep for themselves
  'agent-schedule-runs', // agent-schedule-runs.mjs: each schedule's runs, as its agent's conversation shows them
  'answers.md', // decided.mjs
  'autonomy.json', // autonomy.mjs: each task class's autonomy level and its clean runs
  'brief.json', // brief.mjs
  'catch-up.json', // catch-up.mjs: when the last catch-up was written and the day the daily one last came
  'catch-up-asked.json', // catch-up.mjs: a catch-up `hobkin reports catch-up` asked for, until the running Hobkin takes it
  'catch-up-request.json', // catch-up-request.mjs: retained one-shot request outcome and report receipt
  'client-notices.jsonl', // client-notices.mjs
  'day.json', // day.mjs: the day the morning brief planned and the evening close
  'deleted-reports.json', // reports.mjs
  'desk.json', // desk-queue.mjs: what the desk holds for a digest and what it has let go
  'dream.json', // dream.mjs: dreaming runtime state, progress, cursor, and pending morning recalibration
  'dream-asked.json', // dream.mjs: a dream `hobkin dream now` asked for, until the running Hobkin takes it
  'events', // events.mjs
  'handoffs', // session.mjs, session-jobs.mjs, session-log.mjs
  'hobkin.sqlite', // runtime.mjs, and beside it SQLite's own files, which `backupNow` leaves out
  /^hobkin\.sqlite-(?:wal|shm|journal)$/,
  'imported-reports.json', // history.mjs
  'inbox.jsonl', // inbox.mjs
  'learning.json', // learning/store.mjs
  'learning-actions.jsonl', // learning/store.mjs
  'learning-generation.json', // learning/store.mjs: which clearing of `learning.json` it is, so an index of an earlier one is not used
  'lessons.md', // learning/store.mjs
  'memory-index.json', // memory-index.mjs
  'memory-requests', // memory-command.mjs, hobkins.mjs: what an agent asks of the user's memory, until the running Hobkin answers
  'memory-use.jsonl', // memory-use.mjs: recalls and index builds
  'pasted', // paste-image.mjs
  'pi-directions.json', // retired with Hobkin's copy of Pi's AGENTS.md rules; kept so an older backup still restores
  'presentation.json', // view.mjs
  'remote.json', // remote/credentials.mjs: a known name (and its temp names); NOT_RECORDS excludes the credential.
  'report-attention.json', // telemetry.mjs
  'report-receipts.json', // telemetry.mjs: which reports the user read or caught up on, once the log no longer says
  'review-requests', // review-command.mjs: what a review's own agent asks of its review (host/src/review/agent-requests.ts)
  'schedule-requests', // agent-schedule-command.mjs: what an agent asks of its schedules, until the running Hobkin answers
  'session-requests', // session.mjs, session-jobs.mjs
  'standing-rules.json', // standing-rules.mjs, outward-guard-extension.mjs: the user's standing decision rules
  'swarm-history', // swarm-restore.mjs: what each subagent was asked and did, so the user can be offered it again
  'telemetry.jsonl', // telemetry.mjs
  'tell-requests', // hobkin-tell.mjs
  'templates-seen.json', // routine-templates.mjs
  'unread.json', // unread.mjs: what the user sent that the main agent never read
  'upkeep.json', // work/upkeep.mjs
  'usage.json', // usage.mjs
  'view.json', // view.mjs, patterns.mjs, application.mjs
  'wins-told.json', // work/wins.mjs
  'workflows.json', // workflows.mjs: which workflows are on
  'workflows-seen.json', // workflows.mjs: when each workflow was first seen in its folder
  /^work-reset-\d{4}-\d\d-\d\dT\d\d-\d\d-\d\d-\d{3}Z$/, // work/commands.mjs: what a reset of work mode set aside
  // Historic local API credentials. Known for temporary-name detection; explicitly excluded by NOT_RECORDS.
  'remote.local-dev.json',
]
const OWN_IN_PROJECT: Names = [
  // work/store.mjs, `paths`
  'project.md',
  'directions.md',
  'goals.jsonl',
  'items.jsonl',
  'launches.jsonl',
  'signals.json',
  'state.json',
  'prs',
  'run-guide.md', // the user's run guide (work/run-guide.mjs), kept here and never in the project
  'run-guide.jsonl', // when the run guide was written and run
  'yolo.json', // work/yolo.mjs
  'machines.json', // work/machines.mjs
  'verification-approvals.json', // work/verification/catalog.mjs: the properties the user approved, each by its exact content
  'pulse', // work/build-pulse-run.mjs: what each build's pulse saw, the only record the two ways of building are compared by
  'runs', // work/director.mjs, until Hobkin's cd6f3cc of 2026-11-10: the briefs and reports of runs
]
const OWN_IN_CHECK: Names = [
  'log.md', // checks.mjs
  'memory.md', // checks.mjs
  'cursor.json', // routine-memory.mjs
  'hot.jsonl', // routine-memory.mjs
  'warm.md', // routine-memory.mjs
  'dream.md', // routine-memory.mjs, dream.mjs
  /^once-\d{4}-\d\d-\d\d\.md$/, // checks.mjs: keepOnceFile
]

/** Hobkin's names in a folder inside the home, when the folder is one of the four guarded levels, and null for any other folder. */
function ownNamesIn(folder: string): Names | null {
  if (folder === '') return OWN_AT_HOME
  if (folder === 'runtime') return OWN_IN_RUNTIME
  if (/^work\/[^/]+$/.test(folder)) return OWN_IN_PROJECT
  if (/^checks\/[^/]+$/.test(folder)) return OWN_IN_CHECK
  return null
}

/** For a path at one of the four guarded levels: Hobkin's names there, the path's own name, and whether it is at the root. */
function level(path: string): { own: Names; name: string; home: boolean } | null {
  const slash = path.lastIndexOf('/')
  const folder = slash < 0 ? '' : path.slice(0, slash)
  const own = ownNamesIn(folder)
  if (own === null) return null
  return { own, name: path.slice(slash + 1), home: folder === '' }
}

const named = (own: Names, name: string) => own.some((each) => (typeof each === 'string' ? each === name : each.test(name)))

/**
 * Whether a path at one of the three levels is a file of Hobkin's that is being written at that moment, under a passing
 * name, before it takes its own name's place: `<name>.<random>.tmp` or `<name>.tmp` beside one of Hobkin's names
 * (config.mjs, settings.mjs, reports.mjs and others), or `.AGENTS.md-<random>` (host/src/directions.ts). It is half of
 * a record, and the whole one is taken, so it is left out without a word.
 */
function beingWritten(path: string): boolean {
  const at = level(path)
  if (!at) return false
  if (at.home && /^\.AGENTS\.md-[\w-]+$/.test(at.name)) return true
  return at.name.endsWith('.tmp') && [at.name.slice(0, -4), at.name.replace(/\.[\w-]+\.tmp$/, '')].some((name) => named(at.own, name))
}

function onPurpose(path: string): boolean {
  const local = path.replace(/^(?:migration\/[a-f0-9-]{36}\/data\/)+/i, '')
  return PROCESS_FILES.includes(local) || NOT_RECORDS.some((rule) => rule.test(local)) || beingWritten(local)
}

/**
 * Whether a path inside the home, written with `/`, is at the home's root, in `runtime/` or in a project's folder and is
 * not Hobkin's own: no code of Hobkin's or this client's writes that name there, and no rule leaves it out on purpose.
 */
export function notHobkins(path: string): boolean {
  const at = level(path)
  return at !== null && !named(at.own, at.name) && !onPurpose(path)
}

/** Names zip cannot be handed one to a line: it splits its list at line breaks and at carriage returns. */
const UNNAMEABLE = /[\x00-\x1f\x7f]/
const BEFORE_RESTORE = '-before-restore'

/** Whether a path inside the home, written with `/`, is left out of a backup, with everything under it. */
export const leftOut = (path: string): boolean => onPurpose(path) || notHobkins(path)

/**
 * What a home holds, by `leftOut`: `records` are the paths a backup takes, files and links as they are and folders
 * with a `/` after them, and `kept` the paths it leaves out, each the topmost of what it leaves. `strays` are those of
 * `kept` that are not Hobkin's own (`notHobkins`). A folder that holds `.git` is kept too, wherever it is: a checkout is
 * code, and rolled back it would lose the commits made since. So is a socket, a named pipe or a device: it holds nothing
 * to copy, so leaving it is no failure. `skipped` are records whose names zip cannot be given (a line break or another
 * control character in them): no backup holds them, so a restore leaves them where they are. Nothing under a kept
 * folder is read, so a working copy with a hundred thousand files costs one look. A link is never followed.
 */
export function homeContents(source: string): { records: string[]; kept: string[]; skipped: string[]; strays: string[] } {
  const records: string[] = []
  const kept: string[] = []
  const skipped: string[] = []
  const strays: string[] = []
  const walk = (folder: string) => {
    for (const entry of readdirSync(join(source, folder), { withFileTypes: true })) {
      const path = folder ? `${folder}/${entry.name}` : entry.name
      if (notHobkins(path)) {
        kept.push(path)
        strays.push(path)
      } else if (onPurpose(path)) {
        kept.push(path)
      } else if (!entry.isFile() && !entry.isSymbolicLink() && !entry.isDirectory()) {
        kept.push(path)
      } else if (UNNAMEABLE.test(entry.name)) {
        skipped.push(path)
      } else if (!entry.isDirectory()) {
        if (entry.isSymbolicLink()) {
          // Symlinks pointing outside the home (including absolute `skills/<name>` links to external folders)
          // are kept in place on disk rather than archived, because macOS `/usr/bin/unzip` refuses absolute
          // symlinks and restored records must never link outside the home.
          const target = readlinkSync(join(source, path))
          const sourceReal = realPlace(source)
          const resolved = resolve(dirname(join(sourceReal, path)), target)
          if (isAbsolute(target) || !insidePlaces(sourceReal, resolved)) {
            kept.push(path)
            continue
          }
        }
        records.push(path)
      } else if (lstatSync(join(source, path, '.git'), { throwIfNoEntry: false })) {
        kept.push(path)
      } else {
        records.push(`${path}/`)
        walk(path)
      }
    }
  }
  walk('')
  return { records, kept, skipped, strays }
}

/**
 * How much `path` inside `source` takes on disk, by `du` at low priority, or null when it could not be measured. A link
 * is measured as itself, not followed.
 */
const diskBytes = (source: string, path: string) =>
  new Promise<number | null>((done) => {
    // A folder with something du may not read still gets its total, with a failing exit.
    execFile('nice', ['-n', '10', 'du', '-sk', '--', path], { cwd: source, timeout: 120_000 }, (_error, out) => {
      const kilobytes = /^(\d+)\s/.exec(String(out))?.[1]
      done(kilobytes === undefined ? null : Number(kilobytes) * 1024)
    })
  })

/** Each path with its size on disk, largest first. Never fails: the backup is made, and at worst a size is missing. */
async function measured(source: string, paths: readonly string[]): Promise<BackupStray[]> {
  const sizes: BackupStray[] = new Array(paths.length)
  const dirIndexes: number[] = []
  for (let i = 0; i < paths.length; i++) {
    const path = paths[i]!
    const stat = lstatSync(join(source, path), { throwIfNoEntry: false })
    if (!stat) sizes[i] = { path, bytes: null }
    else if (stat.isDirectory()) dirIndexes.push(i)
    else sizes[i] = { path, bytes: stat.size }
  }
  const DU_CONCURRENCY = 4
  for (let i = 0; i < dirIndexes.length; i += DU_CONCURRENCY) {
    const chunk = dirIndexes.slice(i, i + DU_CONCURRENCY)
    const results = await Promise.all(chunk.map((idx) => diskBytes(source, paths[idx]!)))
    for (let j = 0; j < chunk.length; j++) {
      const idx = chunk[j]!
      sizes[idx] = { path: paths[idx]!, bytes: results[j]! }
    }
  }
  return sizes.sort((a, b) => (b.bytes ?? -1) - (a.bytes ?? -1))
}

/**
 * The boundary to the zip tool, so tests can swap it. `create` zips `records`, paths inside `source`, under the
 * folder's own name, adding to the archive when it is already there, and returns those it could not take; `extract`
 * unpacks to a folder.
 */
export interface Archiver {
  create(source: string, archive: string, records: readonly string[]): Promise<readonly string[] | void>
  extract(archive: string, into: string): Promise<void>
}

const listArchive = (archive: string) =>
  new Promise<string[]>((done, fail) =>
    // Info-ZIP masks non-ASCII names with question marks when listing under the C locale.
    execFile('unzip', ['-Z1', archive], { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C.UTF-8' } }, (error, out) => (error ? fail(error) : done(String(out).split('\n').filter(Boolean)))),
  )

const listArchiveMetadata = (archive: string) =>
  new Promise<string[]>((done, fail) =>
    execFile('unzip', ['-Z', archive], { maxBuffer: 256 * 1024 * 1024, env: { ...process.env, LC_ALL: 'C.UTF-8' } }, (error, out) => (error ? fail(error) : done(String(out).split('\n').filter(Boolean)))),
  )

const ZIPINFO_COUNT = /^Zip file size:\s+\d+\s+bytes,\s+number of entries:\s+(\d+)$/
const ZIPINFO_ENTRY = /^([dlcbps?-][rwxstSTa-]{5,9})\s+\d+\.\d+\s+\S+\s+\d+\s+\S+\s+\S+\s+\S+\s+\S+\s(.*)$/

type ArchiveEntryKind = '-' | 'd' | 'l' | '?'

/**
 * Fast, zero-subprocess reader for standard Unix PKZIP Central Directory entries.
 * Returns `null` for Zip64, multi-disk, or non-Unix archives so the caller falls back to `unzip -Z`.
 */
function readUnixZipCentralDirectory(archive: string): Array<{ kind: ArchiveEntryKind; name: string }> | null {
  let fd: number | null = null
  try {
    fd = openSync(archive, 'r')
    const size = fs.fstatSync(fd).size
    if (size < 22) return null
    const tailLen = Math.min(size, 65_557)
    const tail = Buffer.allocUnsafe(tailLen)
    if (readSync(fd, tail, 0, tailLen, size - tailLen) !== tailLen) return null

    let eocd = -1
    for (let pos = tailLen - 22; pos >= 0; pos--) {
      if (tail.readUInt32LE(pos) === 0x06054b50 && tail.readUInt16LE(pos + 20) === tailLen - (pos + 22)) {
        eocd = pos
        break
      }
    }
    if (eocd < 0) return null

    const diskNum = tail.readUInt16LE(eocd + 4)
    const cdDisk = tail.readUInt16LE(eocd + 6)
    const diskEntries = tail.readUInt16LE(eocd + 8)
    const totalEntries = tail.readUInt16LE(eocd + 10)
    const cdSize = tail.readUInt32LE(eocd + 12)
    const cdOffset = tail.readUInt32LE(eocd + 16)
    if (
      diskNum !== 0 ||
      cdDisk !== 0 ||
      diskEntries !== totalEntries ||
      totalEntries === 0xffff ||
      cdSize === 0xffffffff ||
      cdOffset === 0xffffffff ||
      cdOffset + cdSize > size
    ) {
      return null
    }

    const cd = Buffer.allocUnsafe(cdSize)
    if (readSync(fd, cd, 0, cdSize, cdOffset) !== cdSize) return null

    const entries: Array<{ kind: ArchiveEntryKind; name: string }> = []
    let offset = 0
    for (let i = 0; i < totalEntries; i++) {
      if (offset + 46 > cd.length || cd.readUInt32LE(offset) !== 0x02014b50) return null
      const versionMadeBy = cd.readUInt16LE(offset + 4)
      if ((versionMadeBy >>> 8) !== 3) return null
      const nameLen = cd.readUInt16LE(offset + 28)
      const extraLen = cd.readUInt16LE(offset + 30)
      const commentLen = cd.readUInt16LE(offset + 32)
      const externalAttr = cd.readUInt32LE(offset + 38)
      const next = offset + 46 + nameLen + extraLen + commentLen
      if (next > cd.length) return null

      const name = cd.toString('utf8', offset + 46, offset + 46 + nameLen)
      const fileType = (externalAttr >>> 16) & 0o170000
      const kind: ArchiveEntryKind =
        fileType === 0o120000 ? 'l'
        : fileType === 0o040000 ? 'd'
        : fileType === 0o100000 ? '-'
        : fileType === 0 ? (name.endsWith('/') ? 'd' : '-')
        : '?'
      entries.push({ kind, name })
      offset = next
    }
    return offset === cd.length ? entries : null
  } catch {
    return null
  } finally {
    if (fd !== null) {
      try { closeSync(fd) } catch { /* ignore */ }
    }
  }
}

async function readZipEntriesViaUnzip(archive: string): Promise<Array<{ kind: ArchiveEntryKind; name: string }>> {
  const lines = await listArchiveMetadata(archive)
  let expectedCount: number | null = null
  const parsed: Array<{ kind: ArchiveEntryKind; name: string }> = []
  for (const line of lines) {
    if (expectedCount === null) {
      const countMatch = ZIPINFO_COUNT.exec(line)
      if (countMatch) {
        expectedCount = Number(countMatch[1])
        continue
      }
    }
    const match = ZIPINFO_ENTRY.exec(line)
    if (match) {
      const head = match[1]![0]
      const kind: ArchiveEntryKind = head === '-' || head === 'd' || head === 'l' ? head : '?'
      parsed.push({ kind, name: match[2]! })
    }
  }
  if (expectedCount === null || expectedCount === 0) throw Error('That file is not a Hobkin backup.')
  if (parsed.length !== expectedCount) throw Error('That backup could not be verified before extraction.')
  return parsed
}

const foldArchivePath = (path: string): string => (process.platform === 'darwin' ? path.toLowerCase() : path)

/**
 * Inspects a zip archive before extraction so `unzip` can never write outside the staging folder via
 * absolute paths, `..` traversal segments, duplicate entries, special device nodes, or paths routed
 * through a symlink entry (including case-folded aliases on macOS APFS).
 */
async function validateArchiveBeforeExtract(archive: string): Promise<void> {
  const entries = readUnixZipCentralDirectory(archive) ?? (await readZipEntriesViaUnzip(archive))
  if (entries.length === 0) throw Error('That file is not a Hobkin backup.')

  let top: string | null = null
  const seen = new Set<string>()
  const symlinks = new Set<string>()
  for (const { kind, name } of entries) {
    if (name.startsWith('/') || name.includes('\0')) throw Error('That backup contains an unsafe path.')
    const norm = name.replace(/\/+$/, '')
    if (!norm) throw Error('That backup contains an unsafe path.')
    const segments = norm.split('/')
    if (segments.some((segment) => segment === '' || segment === '.' || segment === '..')) {
      throw Error('That backup contains an unsafe path.')
    }
    if (top === null) top = segments[0]!
    else if (segments[0] !== top) throw Error('That file is not a Hobkin backup.')
    const key = foldArchivePath(norm)
    if (seen.has(key)) throw Error('That backup contains duplicate entries.')
    seen.add(key)

    if (kind !== '-' && kind !== 'd' && kind !== 'l') {
      throw Error('That backup contains an unsupported file entry.')
    }
    if (kind === 'l') {
      if (key === foldArchivePath(top)) throw Error('That backup contains an unsafe symlink.')
      symlinks.add(key)
    }
  }

  if (symlinks.size > 0) {
    for (const key of seen) {
      for (let slash = key.indexOf('/'); slash > 0; slash = key.indexOf('/', slash + 1)) {
        if (symlinks.has(key.slice(0, slash))) {
          throw Error('That backup contains a path traversing a symlink.')
        }
      }
    }
  }
}

/**
 * Verifies every remaining extracted record inside `content` before `swapRecords()` touches the destination:
 * rejects absolute/escaping symlinks and special non-regular entries.
 */
function validateExtractedTree(content: string): void {
  const contentReal = realpathSync(content)
  const walk = (folder: string) => {
    for (const entry of readdirSync(folder, { withFileTypes: true })) {
      const full = join(folder, entry.name)
      const stat = lstatSync(full)
      if (stat.isSymbolicLink()) {
        const target = readlinkSync(full)
        if (!target || target.includes('\0') || isAbsolute(target)) {
          throw Error('That backup contains an unsafe symlink.')
        }
        const direct = resolve(dirname(full), target)
        if (!insidePlaces(contentReal, direct) || !insidePlaces(contentReal, realPlace(direct))) {
          throw Error('That backup contains an unsafe symlink.')
        }
      } else if (stat.isDirectory()) {
        walk(full)
      } else if (!stat.isFile()) {
        throw Error('That backup contains an unsupported file entry.')
      }
    }
  }
  walk(contentReal)
}

const run = (file: string, args: string[], cwd: string | undefined, accepted: readonly number[], input?: string, tool = file) =>
  new Promise<void>((done, fail) => {
    const child = execFile(file, args, { cwd, maxBuffer: 16 * 1024 * 1024 }, (error, _out, stderr) => {
      const code = (error as { code?: unknown } | null)?.code
      if (!error || (typeof code === 'number' && accepted.includes(code))) return done()
      fail(Error(`${tool} failed${typeof code === 'number' ? ` (${code})` : ''}: ${String(stderr).trim().slice(0, 500) || error.message}`))
    })
    // A tool that ends before it has read everything closes its input: its own failure is the one told.
    child.stdin?.on('error', () => {})
    child.stdin?.end(input ?? '')
  })

/**
 * Info-ZIP `zip` and `unzip`, which macOS ships and Linux has: no new dependency, symlinks kept, files over 4 GB handled.
 * Runs at low priority so a big home does not slow the app. Exit 18 from zip means some files could not be read (they
 * changed, went away or may not be read): the archive is still written, and what it lacks is told as not taken.
 */
async function zipInto(source: string, archive: string, records: readonly string[]): Promise<void> {
  const folder = basename(source)
  // The names are given one to a line (`-@`), and nothing is walked by zip itself: only what the rule took goes in. The
  // home's own folder comes first, so a home with no records still makes an archive, which restores to none.
  const names = [`${folder}/\n`, ...records.map((path) => `${folder}/${path}\n`)].join('')
  await run('nice', ['-n', '10', 'zip', '-y', '-q', '-1', archive, '-@'], dirname(source), [18], names, 'zip')
}

export const zipArchiver: Archiver = {
  create: async (source, archive, records) => {
    const folder = basename(source)
    await zipInto(source, archive, records)
    // zip says little about what it passed over, so what the archive lacks is what it missed.
    const taken = new Set(await listArchive(archive))
    return records.filter((path) => !taken.has(`${folder}/${path}`))
  },
  extract: async (archive, into) => {
    await validateArchiveBeforeExtract(archive)
    await run('unzip', ['-q', '-o', archive, '-d', into], undefined, [])
  },
}

/** Where `path` really is, through any link on the way, also when its last parts do not exist yet. */
function realPlace(path: string): string {
  const full = resolve(path)
  try {
    return realpathSync(full)
  } catch {
    const parent = dirname(full)
    return parent === full ? full : join(realPlace(parent), basename(full))
  }
}

/** Whether `path` is `folder` or inside it, using already-resolved real places. */
const insidePlaces = (folderPlace: string, pathPlace: string) => {
  const from = relative(folderPlace, pathPlace)
  return from === '' || (!from.startsWith('..') && !isAbsolute(from))
}

/** Whether `path` is `folder` or inside it, by where both really are: a link cannot hide one inside the other. */
const inside = (folder: string, path: string) => insidePlaces(realPlace(folder), realPlace(path))

/** `hobkin-backup-2026-11-12T22-30-00.zip`: UTC, so names sort in time order through clock changes. */
export function backupName(at: number, suffix = ''): string {
  return `hobkin-backup-${new Date(at).toISOString().slice(0, 19).replaceAll(':', '-')}${suffix}.zip`
}

/** When a backup of this name was taken, or null when the name is not one of ours. */
export function backupTime(name: string): number | null {
  const found = BACKUP_NAME.exec(name)
  if (!found) return null
  const time = Date.parse(`${found[1]}T${found[2]}:${found[3]}:${found[4]}Z`)
  return Number.isNaN(time) ? null : time
}

export const intervalMs = (cadence: BackupCadence): number => (cadence === 'hourly' ? 3_600_000 : 86_400_000)

/** When the next automatic backup is due: one cadence after the last, and now when there is none or it is overdue. */
export function nextRunAt(lastAt: number | null, cadence: BackupCadence, now: number): number {
  return lastAt === null ? now : Math.max(now, lastAt + intervalMs(cadence))
}

/** Backups in the folder, newest first. Half-written files (`.partial`) and strangers are not listed. */
export function listBackups(directory: string): BackupEntry[] {
  let names: string[]
  try {
    names = readdirSync(directory)
  } catch {
    return []
  }
  const found: BackupEntry[] = []
  for (const name of names) {
    const at = backupTime(name)
    const stat = at === null ? undefined : lstatSync(join(directory, name), { bigint: true, throwIfNoEntry: false })
    if (at !== null && stat?.isFile() && stat.nlink === 1n) found.push({ name, at, bytes: Number(stat.size), identity: fileIdentity(stat) })
  }
  return found.sort((a, b) => b.at - a.at || (a.name < b.name ? 1 : -1))
}

const digest = (value: string | Buffer) => createHash('sha256').update(value).digest('hex')
const fileIdentity = (stat: fs.BigIntStats) => digest(`${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}:${stat.ctimeNs}`)

const isSafety = ({ name }: BackupEntry) => name.endsWith(`${BEFORE_RESTORE}.zip`)

/**
 * Deletes all but the newest `limit` backups (at least one is always kept). The copies a restore takes first are not
 * counted: the newest `BACKUP_SAFETY_KEPT` of them are kept whatever the limit, so a restore can be undone. Returns
 * the names removed.
 */
function pruneBackupsWithRemaining(directory: string, limit: number): { removed: string[]; remaining: BackupEntry[] } {
  const keep = Math.max(1, Math.floor(limit))
  const all = listBackups(directory)
  const regular: BackupEntry[] = []
  const safety: BackupEntry[] = []
  for (const entry of all) {
    if (isSafety(entry)) safety.push(entry)
    else regular.push(entry)
  }
  const old = [...regular.slice(keep), ...safety.slice(BACKUP_SAFETY_KEPT)]
  const removedSet = new Set(old.map(({ name }) => name))
  for (const { name } of old) rmSync(join(directory, name), { force: true })
  return {
    removed: old.map(({ name }) => name),
    remaining: old.length ? all.filter(({ name }) => !removedSet.has(name)) : all,
  }
}

export function pruneBackups(directory: string, limit: number): string[] {
  return pruneBackupsWithRemaining(directory, limit).removed
}

/**
 * A backup just made, the paths in the home it could not take (files it could not read, and names zip cannot be given),
 * and what it left out as not Hobkin's own, with sizes, largest first.
 */
export type BackupMade = BackupEntry & { skipped: string[]; strays: BackupStray[] }

const STORE_NAME = /\.(?:sqlite3?|db)$/

/** Whether a record is a SQLite database: a file, not a link, that starts as SQLite's own files start. */
function isStore(file: string): boolean {
  try {
    if (!lstatSync(file).isFile()) return false
    const handle = openSync(file, 'r')
    try {
      const head = Buffer.alloc(16)
      return readSync(handle, head, 0, 16, 0) === 16 && head.toString('latin1') === 'SQLite format 3\0'
    } finally {
      closeSync(handle)
    }
  } catch {
    return false
  }
}

/**
 * A whole copy of a SQLite store that Hobkin may have open and be writing, made by SQLite itself from a read-only
 * connection in one read: one file, with its write-ahead log folded in, so no checkpoint can tear it.
 */
function copyStore(from: string, to: string): void {
  mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
  const store = new DatabaseSync(from, { readOnly: true, timeout: 10_000 })
  try {
    store.prepare('VACUUM INTO ?').run(to)
  } finally {
    store.close()
  }
  chmodSync(to, 0o600)
}

/**
 * Zips Hobkin's records in `source` into `directory` under the time's name. It is written under another name first, so
 * a failure leaves no archive that looks whole. Each SQLite store goes in as SQLite's own copy of it, under its name,
 * and its `-wal`, `-shm` and `-journal` files stay out, so a restored store never meets a log that is not its own.
 */
export async function backupNow(source: string, directory: string, now: number, archiver: Archiver = zipArchiver, suffix = ''): Promise<BackupMade> {
  if (!statSync(source, { throwIfNoEntry: false })?.isDirectory()) throw Error(`There is nothing to back up at ${source}.`)
  if (inside(source, directory)) throw Error('The backups folder must be outside the folder it backs up.')
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  // Two in the same second get the next free second.
  let at = Math.floor(now / 1000) * 1000
  while (existsSync(join(directory, backupName(at, suffix)))) at += 1000
  const name = backupName(at, suffix)
  const partial = join(directory, `${name}.partial`)
  const copies = join(directory, `${name}.stores`)
  const { records, skipped, strays } = homeContents(source)
  const stores = records.filter((path) => STORE_NAME.test(path) && isStore(join(source, path)))
  const theirs = new Set(stores.flatMap((path) => [path, `${path}-wal`, `${path}-shm`, `${path}-journal`]))
  try {
    if (stores.length) {
      mkdirSync(copies, { recursive: true, mode: 0o700 })
      chmodSync(copies, 0o700)
    }
    for (const path of stores) {
      try {
        copyStore(join(source, path), join(copies, basename(source), path))
      } catch (error) {
        throw Error(`SQLite could not copy ${path}: ${error instanceof Error ? error.message : String(error)}`)
      }
    }
    const mainRecords = records.filter((path) => !theirs.has(path))
    let missed: string[]
    if (archiver === zipArchiver && stores.length) {
      // List the archive once after both passes instead of spawning unzip -Z1 twice.
      const folder = basename(source)
      await zipInto(source, partial, mainRecords)
      await zipInto(join(copies, folder), partial, stores)
      const taken = new Set(await listArchive(partial))
      missed = [
        ...mainRecords.filter((path) => !taken.has(`${folder}/${path}`)),
        ...stores.filter((path) => !taken.has(`${folder}/${path}`)),
      ]
    } else {
      missed = [...((await archiver.create(source, partial, mainRecords)) ?? [])]
      if (stores.length) missed.push(...((await archiver.create(join(copies, basename(source)), partial, stores)) ?? []))
    }
    chmodSync(partial, 0o600)
    fs.renameSync(partial, join(directory, name))
    return { name, at, bytes: statSync(join(directory, name)).size, skipped: [...skipped, ...missed], strays: await measured(source, strays) }
  } catch (error) {
    rmSync(partial, { force: true })
    throw error
  } finally {
    rmSync(copies, { recursive: true, force: true })
  }
}

type RestoreGuard = (content: string, replace: () => void) => Promise<void>

export interface RestoreOptions {
  archiver?: Archiver
  withClosedStore?: RestoreGuard
  /**
   * Runs once the archive is unpacked and checked, just before the data is replaced: the place to take a copy of what is
   * there. It returns the paths that copy could not take, and the restore leaves those where they are.
   */
  beforeReplace?: () => Promise<readonly string[] | void>
  /** Last exact-entry and scope guard while the home is held closed. */
  beforeSwap?: () => void
}

/**
 * Puts Hobkin's records in `dest` back as the archive has them. Destructive, so it is reached only through the confirmed
 * command. The archive is unpacked and checked beside `dest` first (`<home>.restoring`); a bad archive changes nothing.
 *
 * What a backup leaves out never moves: the working copies stay at their paths the whole time, so an agent working in
 * one keeps its folder, and whatever the archive holds of them (an older backup of the whole home did) is not taken.
 * Only records move, each by one rename: the home's own are set aside in `<home>.replaced`, then the archive's go in.
 * When a rename fails everything is moved back, and the home is as it was. When moving back fails too, what could not
 * go back stays in `<home>.replaced` and the error says so: a failed restore deletes nothing but the archive's
 * unpacked copy. A `<home>.replaced` left by a restore cut short is never cleared: the next restore stops and names it.
 * A record no backup could take (see `homeContents`, and what `beforeReplace` says its copy missed) stays where it is.
 *
 * Needs a restart of Hobkin to be seen: a running Hobkin still holds the old files open.
 */
export async function restoreBackup(archive: string, dest: string, { archiver = zipArchiver, beforeReplace, withClosedStore, beforeSwap }: RestoreOptions = {}): Promise<void> {
  if (!statSync(archive, { throwIfNoEntry: false })?.isFile()) throw Error('That backup is not there.')
  if (inside(dest, archive)) throw Error(`That backup is inside ${dest}, so restoring it would take the backups away with the records it replaces. Keep the backups outside the Hobkin folder.`)
  const staging = `${dest}.restoring`
  const aside = `${dest}.replaced`
  if (lstatSync(aside, { throwIfNoEntry: false })) {
    throw Error(`A restore that did not finish left ${aside}, which may hold the only copy of some of Hobkin's records from before it. Move what you need from it back into ${dest}, remove it, then restore again.`)
  }
  // Only ever an unpacked copy of an archive, so one left behind is cleared.
  rmSync(staging, { recursive: true, force: true })
  mkdirSync(staging, { recursive: true, mode: 0o700 })
  chmodSync(staging, 0o700)
  try {
    await archiver.extract(archive, staging)
    const folders = readdirSync(staging, { withFileTypes: true })
    if (folders.length !== 1 || !folders[0]!.isDirectory()) throw Error('That file is not a Hobkin backup.')
    const content = join(staging, folders[0]!.name)
    // Nothing a backup leaves out is taken from an archive, wherever it sits in it: an older backup of the whole home held working copies.
    for (const path of homeContents(content).kept) rmSync(join(content, path), { recursive: true, force: true })
    validateExtractedTree(content)
    const notTaken = (await beforeReplace?.()) ?? []
    const replace = () => {
      beforeSwap?.()
      mkdirSync(dest, { recursive: true, mode: 0o700 })
      swapRecords(dest, content, aside, restorePlan(dest, content, notTaken))
    }
    if (withClosedStore) await withClosedStore(content, replace)
    else replace()
  } finally {
    rmSync(staging, { recursive: true, force: true })
  }
}

/** The folders a restore leaves where they are: the home itself (`''`) and every folder above something a backup leaves out. */
function holders(kept: readonly string[]): Set<string> {
  const found = new Set([''])
  for (const path of kept) for (let end = path.indexOf('/'); end > 0; end = path.indexOf('/', end + 1)) found.add(path.slice(0, end))
  return found
}

/**
 * What a restore moves, as paths inside the home, each a whole entry of a folder that stays: `out` the home's records,
 * `into` the archive's. What a backup leaves out is in neither list, in the home or in the archive, and neither is a
 * record no backup holds: one whose name zip cannot be given, or one in `notTaken`, so a restore never deletes a record
 * it cannot give back.
 */
function restorePlan(dest: string, content: string, notTaken: readonly string[] = []): { out: string[]; into: string[] } {
  const { kept, skipped } = homeContents(dest)
  const keep = new Set([...kept, ...skipped, ...notTaken.map((path) => path.replace(/\/$/, ''))])
  const stay = holders([...keep])
  const entries = (root: string, folder: string) =>
    readdirSync(join(root, folder))
      .map((name) => (folder ? `${folder}/${name}` : name))
      .filter((path) => !keep.has(path) && !stay.has(path) && !leftOut(path))
  const out: string[] = []
  const into: string[] = []
  for (const folder of stay) {
    out.push(...entries(dest, folder))
    const there = lstatSync(join(content, folder), { throwIfNoEntry: false })
    if (!there) continue
    if (!there.isDirectory()) throw Error(`That backup has a file at ${folder}, where the home has a folder of what backups leave out. Nothing was changed.`)
    into.push(...entries(content, folder))
  }
  return { out, into }
}

const moved = (from: string, to: string): boolean => {
  try {
    mkdirSync(dirname(to), { recursive: true, mode: 0o700 })
    fs.renameSync(from, to)
    return true
  } catch {
    return false
  }
}

/** Removes `folder` when it holds nothing but empty folders, and says whether it is gone. */
function removeEmpty(folder: string): boolean {
  try {
    if (!lstatSync(folder, { throwIfNoEntry: false })) return true
    for (const entry of readdirSync(folder, { withFileTypes: true })) if (!entry.isDirectory() || !removeEmpty(join(folder, entry.name))) return false
    rmdirSync(folder)
    return true
  } catch {
    return false
  }
}

function swapRecords(dest: string, content: string, aside: string, { out, into }: { out: string[]; into: string[] }): void {
  const setAside: string[] = []
  const movedIn: string[] = []
  try {
    if (out.length) {
      mkdirSync(aside, { recursive: true, mode: 0o700 })
      chmodSync(aside, 0o700)
    }
    for (const path of out) {
      mkdirSync(dirname(join(aside, path)), { recursive: true, mode: 0o700 })
      fs.renameSync(join(dest, path), join(aside, path))
      setAside.push(path)
    }
    for (const path of into) {
      fs.renameSync(join(content, path), join(dest, path))
      movedIn.push(path)
    }
  } catch (error) {
    // The archive's records go back to its unpacked copy, then the home's own back into the home.
    for (const path of movedIn.reverse()) moved(join(dest, path), join(content, path))
    const stuck = setAside.reverse().filter((path) => !moved(join(aside, path), join(dest, path)))
    if (stuck.length === 0 && removeEmpty(aside)) throw error
    const named = stuck.slice(0, 3).join(', ') + (stuck.length > 3 ? ` and ${stuck.length - 3} more` : '')
    throw Error(
      `The restore stopped part way (${error instanceof Error ? error.message : String(error)}) and could not put everything back. Nothing was deleted and no working copy was moved: ` +
        `what could not go back is in ${aside}, at the paths it had in the home${named ? ` (${named})` : ''}, and the home holds the rest. Move it back into ${dest}, then remove ${aside}.`,
    )
  }
  // Something a backup leaves out that was made in a record's folder while it was set aside (a new tree) goes back.
  const made = () => (lstatSync(aside, { throwIfNoEntry: false }) ? homeContents(aside).kept : [])
  for (const path of made()) if (!lstatSync(join(dest, path), { throwIfNoEntry: false })) moved(join(aside, path), join(dest, path))
  const strays = made()
  if (strays.length) throw Error(`Restored, but ${aside} holds what was made during the restore and backups leave out (${strays.slice(0, 3).join(', ')}). Move it back into ${dest}, then remove ${aside}.`)
  try {
    rmSync(aside, { recursive: true, force: true })
  } catch {
    // What is left there is only what the restore replaced; the next restore names the folder.
  }
}

const configFile = (directory: string) => join(directory, 'config.json')

function configVersion(directory: string): string {
  const stat = lstatSync(configFile(directory), { bigint: true, throwIfNoEntry: false })
  if (!stat) return digest(`missing:${realPlace(directory)}`)
  if (!stat.isFile() || stat.nlink !== 1n || stat.size > 65536n) throw Error('Backup settings unavailable.')
  return digest(`${fileIdentity(stat)}:${digest(readFileSync(configFile(directory)))}`)
}

/** The saved settings, with the defaults for anything missing or not valid. */
export function readBackupConfig(directory: string): BackupConfig {
  let saved: Partial<BackupConfig> = {}
  try {
    saved = JSON.parse(readFileSync(configFile(directory), 'utf8')) as Partial<BackupConfig>
  } catch {
    // Nothing saved yet, or not readable: the defaults.
  }
  const { enabled, cadence, limit } = DEFAULT_BACKUP_CONFIG
  return {
    enabled: typeof saved.enabled === 'boolean' ? saved.enabled : enabled,
    cadence: BACKUP_CADENCES.includes(saved.cadence as BackupCadence) ? (saved.cadence as BackupCadence) : cadence,
    limit: Number.isInteger(saved.limit) && saved.limit! >= 1 && saved.limit! <= BACKUP_LIMIT_MAX ? saved.limit! : limit,
  }
}

export function writeBackupConfig(directory: string, config: BackupConfig): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 })
  chmodSync(directory, 0o700)
  const temporary = `${configFile(directory)}.tmp`
  writeFileSync(temporary, JSON.stringify(config, null, 2), { mode: 0o600 })
  chmodSync(temporary, 0o600)
  fs.renameSync(temporary, configFile(directory))
}

export interface BackupsOptions {
  withClosedStore?: RestoreGuard
  /** The folder to back up: the Hobkin home. */
  source: string
  /** Where backups and their settings are kept. Outside `source`. */
  directory: string
  now?: () => number
  archiver?: Archiver
  /** Runs `run` after `ms` and returns how to cancel it. A timer that does not keep the process alive when not given. */
  timer?: (run: () => void, ms: number) => () => void
  log?: (line: string) => void
  /**
   * Why a restore must wait now (an agent or a routine running, Hobkin answering), or null when nothing runs. A restore
   * swaps the records under a running Hobkin, so it is refused while this says something.
   */
  busy?: () => string | null
}

const RETRY_MS = 15 * 60_000

/**
 * What the newest backup could not take, and what it left out as not Hobkin's own, kept beside the backups so it is still
 * told after the host restarts.
 */
const skippedFile = (directory: string) => join(directory, 'skipped.json')

const isStray = (entry: unknown): entry is BackupStray => {
  const { path, bytes } = (entry ?? {}) as Partial<BackupStray>
  return typeof path === 'string' && (bytes === null || Number.isFinite(bytes))
}

function readNote(directory: string, backups: readonly BackupEntry[]): Pick<BackupState, 'skipped' | 'strays'> {
  try {
    const saved = JSON.parse(readFileSync(skippedFile(directory), 'utf8')) as { name?: unknown; paths?: unknown; strays?: unknown }
    if (typeof saved.name !== 'string' || backups[0]?.name !== saved.name) return { skipped: null, strays: null }
    const paths = Array.isArray(saved.paths) ? saved.paths.filter((path): path is string => typeof path === 'string') : []
    const strays = Array.isArray(saved.strays) ? saved.strays.filter(isStray) : []
    return {
      skipped: paths.length ? { name: saved.name, paths } : null,
      strays: strays.length ? { name: saved.name, entries: strays } : null,
    }
  } catch {
    return { skipped: null, strays: null }
  }
}

const realTimer = (run: () => void, ms: number) => {
  const handle = setTimeout(run, ms)
  handle.unref()
  return () => clearTimeout(handle)
}

/** The settings, the schedule and the one-at-a-time rule around the functions above. */
export class Backups {
  private readonly source: string
  private readonly directory: string
  private readonly sourcePlace: string
  private readonly directoryPlace: string
  private readonly clock: () => number
  private readonly archiver: Archiver
  private readonly timer: (run: () => void, ms: number) => () => void
  private readonly log: (line: string) => void
  private readonly withClosedStore?: RestoreGuard
  private readonly busy: () => string | null
  private working: BackupState['busy'] = null
  private failure: string | null = null
  private next: number | null = null
  private retryAt = 0
  private cancel: (() => void) | null = null
  private closed = false

  constructor({ source, directory, now = Date.now, archiver = zipArchiver, timer = realTimer, log = () => {}, busy = () => null, withClosedStore }: BackupsOptions) {
    this.withClosedStore = withClosedStore
    this.source = source
    this.directory = directory
    this.sourcePlace = realPlace(source)
    this.directoryPlace = realPlace(directory)
    this.clock = now
    this.archiver = archiver
    this.timer = timer
    this.log = log
    this.busy = busy
  }

  private assertScope(): void {
    const directory = lstatSync(this.directory, { throwIfNoEntry: false })
    const sourceNow = realPlace(this.source)
    const dirNow = realPlace(this.directory)
    if (sourceNow !== this.sourcePlace || dirNow !== this.directoryPlace || (directory && !directory.isDirectory()) || insidePlaces(sourceNow, dirNow)) throw Error('The backup home or directory changed.')
  }

  state(): BackupState {
    this.assertScope()
    const version = configVersion(this.directory)
    const config = readBackupConfig(this.directory)
    const backups = listBackups(this.directory)
    if (configVersion(this.directory) !== version) throw Error('Backup settings changed. Read again.')
    return {
      config,
      configVersion: version,
      backups,
      busy: this.working,
      lastError: this.failure,
      nextAt: this.next,
      directory: this.directory,
      ...readNote(this.directory, backups),
    }
  }

  /** Starts the schedule from the newest backup, so a host that restarts does not back up again at once. */
  start(): void {
    this.assertScope()
    // A backup cut short by the host stopping left a partial file, and the stores it was copying, behind.
    for (const name of safeReaddir(this.directory)) {
      if (name.startsWith('hobkin-backup-') && (name.endsWith('.partial') || name.endsWith('.stores'))) rmSync(join(this.directory, name), { recursive: true, force: true })
    }
    this.arm()
  }

  /** Says what a backup just made could not take, and what it left out as not Hobkin's own: in the state, beside the backups, and in the log. */
  private noteSkipped({ name, skipped, strays }: BackupMade): void {
    try {
      if (skipped.length || strays.length) {
        const file = skippedFile(this.directory)
        writeFileSync(file, JSON.stringify({ name, paths: skipped, strays }), { mode: 0o600 })
        chmodSync(file, 0o600)
      } else rmSync(skippedFile(this.directory), { force: true })
    } catch {
      // The backup is made; only the note of what it missed is lost, and the log still has it.
    }
    if (skipped.length) this.log(`The backup ${name} could not take ${skipped.length} file${skipped.length === 1 ? '' : 's'}: ${skipped.slice(0, 5).join(', ')}`)
    if (strays.length) this.log(`The backup ${name} left out what Hobkin did not write: ${strays.slice(0, 5).map(({ path }) => path).join(', ')}`)
  }

  close(): void {
    this.closed = true
    this.cancel?.()
    this.cancel = null
  }

  setConfig(change: Partial<BackupConfig>, version?: string): BackupState {
    this.assertScope()
    if (this.working) throw Error(`A ${this.working} is already running.`)
    if (version !== undefined && version !== configVersion(this.directory)) throw Error('Backup settings changed. Read again.')
    const config = { ...readBackupConfig(this.directory), ...change }
    if (!Number.isInteger(config.limit) || config.limit < 1 || config.limit > BACKUP_LIMIT_MAX) throw Error(`The limit is a whole number from 1 to ${BACKUP_LIMIT_MAX}.`)
    if (typeof config.enabled !== 'boolean' || !BACKUP_CADENCES.includes(config.cadence)) throw Error('Invalid backup schedule.')
    writeBackupConfig(this.directory, config)
    // A lower limit takes effect now, not at the next backup.
    const backups = config.enabled ? pruneBackupsWithRemaining(this.directory, config.limit).remaining : undefined
    this.arm(config, backups)
    return this.state()
  }

  async backupNow(): Promise<BackupState> {
    this.assertScope()
    let config: BackupConfig | undefined
    let remaining: BackupEntry[] | undefined
    await this.exclusive('backup', async () => {
      this.noteSkipped(await backupNow(this.source, this.directory, this.clock(), this.archiver))
      config = readBackupConfig(this.directory)
      remaining = pruneBackupsWithRemaining(this.directory, config.limit).remaining
    })
    this.arm(config, remaining)
    return this.state()
  }

  /**
   * Puts the records back as a backup has them, after taking a copy of what is there. The caller has the user's
   * confirmation. Refused while anything runs (`busy`).
   */
  restoreWait(): string | null {
    return this.working ? `A ${this.working} is already running.` : this.busy()
  }

  async restoreConfirmed(name: string, identity: string, phrase: string, guard: () => boolean = () => true): Promise<{ restored: string; safety: string | null }> {
    if (typeof phrase !== 'string' || phrase.trim().toLowerCase() !== 'restore') throw Error('Type restore to confirm.')
    if (!/^[a-f0-9]{64}$/.test(identity)) throw Error('Select an exact backup first.')
    return this.restore(name, identity, guard)
  }

  async restore(name: string, identity?: string, guard: () => boolean = () => true): Promise<{ restored: string; safety: string | null }> {
    if (backupTime(name) === null) throw Error('That is not one of the backups.')
    const checkEntry = () => {
      this.assertScope()
      if (identity !== undefined) {
        const stat = lstatSync(join(this.directory, name), { bigint: true, throwIfNoEntry: false })
        if (!stat?.isFile() || stat.nlink !== 1n || fileIdentity(stat) !== identity) throw Error('The selected backup changed. Select again.')
      }
    }
    const check = () => {
      checkEntry()
      if (!guard()) throw Error('The backup home changed. Select again.')
      const waiting = this.busy()
      if (waiting) throw Error(`A restore waits until nothing runs. ${waiting}`)
    }
    check()
    let safety: string | null = null
    await this.exclusive('restore', () =>
      restoreBackup(join(this.directory, name), this.source, {
        archiver: this.archiver,
        withClosedStore: this.withClosedStore,
        beforeSwap: checkEntry,
        beforeReplace: async () => {
          check()
          const made = await backupNow(this.source, this.directory, this.clock(), this.archiver, BEFORE_RESTORE)
          safety = made.name
          this.noteSkipped(made)
          check()
          return made.skipped
        },
      }),
    )
    this.arm()
    return { restored: name, safety }
  }

  private async exclusive(kind: 'backup' | 'restore', work: () => Promise<void>): Promise<void> {
    if (this.working) throw Error(`A ${this.working} is already running.`)
    this.working = kind
    try {
      await work()
      if (kind === 'backup') this.failure = null
    } catch (error) {
      if (kind === 'backup') this.failure = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      this.working = null
    }
  }

  private arm(preloadedConfig?: BackupConfig, preloadedBackups?: BackupEntry[]): void {
    this.cancel?.()
    this.cancel = null
    this.next = null
    try { this.assertScope() } catch { return }
    const { enabled, cadence } = preloadedConfig ?? readBackupConfig(this.directory)
    if (!enabled || this.closed) return
    // The copy a restore takes first counts too, so the next automatic backup comes a whole cadence after a restore, and
    // its pruning never follows the restore at once and takes the backup it restored from.
    const last = (preloadedBackups ?? listBackups(this.directory))[0]?.at ?? null
    const now = this.clock()
    this.next = Math.max(nextRunAt(last, cadence, now), this.retryAt)
    this.cancel = this.timer(() => void this.tick(), Math.max(0, this.next - now))
  }

  private async tick(): Promise<void> {
    let config: BackupConfig | undefined
    let remaining: BackupEntry[] | undefined
    try {
      this.assertScope()
      if (this.working) throw Error(`A ${this.working} is already running.`)
      await this.exclusive('backup', async () => {
        this.noteSkipped(await backupNow(this.source, this.directory, this.clock(), this.archiver))
        config = readBackupConfig(this.directory)
        remaining = pruneBackupsWithRemaining(this.directory, config.limit).remaining
      })
      this.retryAt = 0
    } catch (error) {
      config = readBackupConfig(this.directory)
      this.retryAt = this.clock() + Math.min(RETRY_MS, intervalMs(config.cadence))
      this.log(`Automatic backup failed: ${error instanceof Error ? error.message : String(error)}`)
    }
    this.arm(config, remaining)
  }
}

const safeReaddir = (directory: string): string[] => {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}
