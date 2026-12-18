/**
 * What is known about a project's checks, kept by content (098-check-evidence). One line for each result in
 * `work/<project>/evidence.jsonl`: the check, how it ended, the git tree it ran on, and who saw it. The tree is the key
 * and not the commit, so an amended message, a rebase that changes nothing and a way back to earlier content all find
 * what was already checked, and a merge that makes new content does not.
 *
 * Only a pass and a failure are results. A check that was skipped, cancelled or has not ended writes nothing, so it
 * reads as unknown. Four sources ran in a clean checkout: the code host's checks (`ci`), a paired machine (`pool`),
 * hobkin's proof lane (`lane`) and the review's checkout (`review`). One did not: a check the agent ran in its own tree
 * while hobkin watched (`run`). A reader that lands or grades takes only the clean four.
 *
 * `_specs/tla/work/CheckEvidence.tla` is the model of these rules.
 */
import { execFileSync } from 'node:child_process';
import { closeSync, copyFileSync, fstatSync, mkdtempSync, openSync, readSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readVersioned } from '../file-version.mjs';
import { appendEvent, paths } from './store.mjs';

export const CLEAN_SOURCES = Object.freeze(['ci', 'pool', 'lane', 'review']);
export const SOURCES = Object.freeze([...CLEAN_SOURCES, 'run']);
export const SCOPES = Object.freeze(['full', 'filtered']);

const TREE = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;
const MOST_CHECK = 240;
const MOST_COMMAND = 300;
const MOST_URL = 500;
// A reader takes the end of the ledger. What is older than this reads as unknown, and the run that follows writes it anew.
const MOST_READ_BYTES = 4 * 1024 * 1024;
const GIT_TIMEOUT_MS = 30000;
const FILTER_FLAGS = new Set([
  '-t', '--test-name-pattern', '--testNamePattern',
  '-k', '--grep', '-g',
  '-n', '--name',
  '--filter',
  '-e', '--exclude',
  '--only', '--test-only',
  '--tag', '--example',
  '--test-skip-pattern',
]);
const LINE_PIN = /\.[a-z0-9]{1,8}:\d+(?::\d+)?$/i;
const URL_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function shellWords(command) {
  const words = [];
  let current = '';
  let quote = null;
  for (let i = 0; i < command.length; i += 1) {
    const ch = command[i];
    if (quote) {
      if (ch === '\\' && quote === '"' && i + 1 < command.length) {
        current += command[i + 1];
        i += 1;
      } else if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      quote = ch;
    } else if (ch === '\\' && i + 1 < command.length) {
      current += command[i + 1];
      i += 1;
    } else if (/\s/.test(ch)) {
      if (current) {
        words.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (current) words.push(current);
  return words;
}

/** Whether a check command ran only a filtered subset of cases (via filter flags or line-pinned test paths). */
export function isFilteredCommand(command) {
  if (typeof command !== 'string' || !command.trim()) return false;
  for (const word of shellWords(command)) {
    const flag = word.split('=')[0];
    if (FILTER_FLAGS.has(flag)) return true;
    if (!word.startsWith('-') && !URL_SCHEME.test(word) && LINE_PIN.test(word)) return true;
  }
  return false;
}

const isFilteredRecord = record => record?.scope === 'filtered' || isFilteredCommand(record?.command);
const timeOf = record => {
  const parsed = Date.parse(record?.at ?? '');
  return Number.isNaN(parsed) ? -Infinity : parsed;
};

/** Resolves the newest result per (check, source) by timestamp; on equal timestamps, failed wins over passed. */
function resolveNewest(records) {
  const newest = new Map();
  for (const record of records) {
    const key = `${record.check}\0${record.source}`;
    const existing = newest.get(key);
    if (!existing) {
      newest.set(key, record);
      continue;
    }
    const recordAt = timeOf(record);
    const existingAt = timeOf(existing);
    if (recordAt > existingAt) {
      newest.set(key, record);
    } else if (recordAt === existingAt && (record.outcome === 'failed' || existing.outcome !== 'failed')) {
      newest.set(key, record);
    }
  }
  return [...newest.values()].sort((a, b) => a.check.localeCompare(b.check) || a.source.localeCompare(b.source));
}

export const evidencePath = (root, slug) => join(paths(root, slug).directory, 'evidence.jsonl');

/** How a host's check run ended, as a result. Null for one that says nothing about the content: skipped, neutral, cancelled, stale, or not ended. */
export function outcomeOfCheckRun({ status, conclusion }) {
  if (status !== 'completed') return null;
  if (conclusion === 'success') return 'passed';
  return conclusion === 'failure' || conclusion === 'timed_out' ? 'failed' : null;
}

const clip = (value, most) => (typeof value === 'string' && value ? value.slice(0, most) : undefined);
const defined = record => Object.fromEntries(Object.entries(record).filter(([, value]) => value !== undefined));

/**
 * Keeps one result and gives it back, or null for an outcome that is not one. A result with no real tree, check or
 * source is a mistake in the caller, so it throws.
 */
export function recordEvidence(root, slug, { check, tree, outcome, source, scope, head, by, command, durationMs, url }, now = Date.now()) {
  if (typeof check !== 'string' || !check.trim() || check.length > MOST_CHECK) throw Error('A result needs the name of its check.');
  if (!TREE.test(tree ?? '')) throw Error('A result needs the git tree it ran on.');
  if (!SOURCES.includes(source)) throw Error(`A result's source is one of: ${SOURCES.join(', ')}.`);
  if (scope !== undefined && !SCOPES.includes(scope)) throw Error(`A result's scope is one of: ${SCOPES.join(', ')}.`);
  if (outcome !== 'passed' && outcome !== 'failed') return null;
  const resolvedScope = scope === 'filtered' || isFilteredCommand(command) ? 'filtered' : 'full';
  const record = defined({
    at: new Date(now).toISOString(), check, tree, outcome, source, scope: resolvedScope,
    head: TREE.test(head ?? '') ? head : undefined,
    by: clip(by, MOST_CHECK), command: clip(command, MOST_COMMAND), url: clip(url, MOST_URL),
    durationMs: Number.isSafeInteger(durationMs) && durationMs >= 0 ? durationMs : undefined,
  });
  appendEvent(evidencePath(root, slug), record);
  return record;
}

const ledgerCache = new Map();

/** The ledger's records, oldest first, from the end of the file. */
function readLedger(root, slug) {
  const path = evidencePath(root, slug);
  return readVersioned(ledgerCache, path, () => {
    let file;
    try {
      file = openSync(path, 'r');
    } catch {
      return [];
    }
    try {
      const { size } = fstatSync(file);
      const from = Math.max(0, size - MOST_READ_BYTES);
      const bytes = Buffer.alloc(size - from);
      readSync(file, bytes, 0, bytes.length, from);
      const lines = bytes.toString('utf8').split('\n');
      // A read that starts inside a line drops that line.
      if (from > 0) lines.shift();
      return lines.flatMap(line => {
        try {
          const record = JSON.parse(line);
          return record && TREE.test(record.tree ?? '') && typeof record.check === 'string' && SOURCES.includes(record.source) ? [record] : [];
        } catch {
          return [];
        }
      });
    } finally {
      closeSync(file);
    }
  }, 64);
}

/** Everything known for a tree: the newest result of each source for each check, by timestamp, then check and source. */
export function evidenceAt(root, slug, tree) {
  return resolveNewest(readLedger(root, slug).filter(record => record.tree === tree));
}

/**
 * What a reader knows of a check on a tree. `check` is one name, or each name that answers the reader's question: a
 * whole suite speaks for one of its files. A `clean` reader takes only what ran in a clean checkout. When `scope` is
 * `'full'` (the default), a filtered `passed` result never satisfies a broader lookup, while a filtered `failed` result
 * still counts as a failure. Failed wins over passed across the sources taken, and with neither the answer is `unknown`.
 */
export function known(root, slug, { tree, check, clean = false, scope = 'full' }) {
  const names = [check].flat();
  const taken = clean ? CLEAN_SOURCES : SOURCES;
  const eligible = TREE.test(tree ?? '')
    ? readLedger(root, slug).filter(record => record.tree === tree
      && names.includes(record.check)
      && taken.includes(record.source)
      && (scope !== 'full' || record.outcome === 'failed' || !isFilteredRecord(record)))
    : [];
  const results = resolveNewest(eligible);
  const outcome = results.some(result => result.outcome === 'failed') ? 'failed' : results.some(result => result.outcome === 'passed') ? 'passed' : 'unknown';
  return { outcome, results };
}

const gitText = (cwd, args, env) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: GIT_TIMEOUT_MS, ...(env ? { env } : {}) }).trim();

/** The tree of a commit, or null when there is no such commit. */
export function treeOf(cwd, revision = 'HEAD') {
  try {
    const tree = gitText(cwd, ['rev-parse', '--verify', '--quiet', `${revision}^{tree}`]);
    return TREE.test(tree) ? tree : null;
  } catch {
    return null;
  }
}

/** The full name of a commit, or null. */
export function commitOf(cwd, revision) {
  try {
    const commit = gitText(cwd, ['rev-parse', '--verify', '--quiet', `${revision}^{commit}`]);
    return TREE.test(commit) ? commit : null;
  } catch {
    return null;
  }
}

/**
 * The tree the files would make as they are now, committed or not, so a check that ran on them is kept for exactly that
 * content. It is made in an index of its own, copied from the checkout's so unchanged files are not read again: nothing
 * is staged and no file is touched. Null when the folder is no checkout.
 */
export function workingTree(cwd) {
  let scratch;
  try {
    const real = gitText(cwd, ['rev-parse', '--path-format=absolute', '--git-path', 'index']);
    scratch = mkdtempSync(join(tmpdir(), 'hobkin-tree-'));
    const index = join(scratch, 'index');
    try {
      copyFileSync(real, index);
    } catch {
      // A checkout with no index yet starts from an empty one.
    }
    const env = { ...process.env, GIT_INDEX_FILE: index };
    gitText(cwd, ['add', '--all'], env);
    const tree = gitText(cwd, ['write-tree'], env);
    return TREE.test(tree) ? tree : null;
  } catch {
    return null;
  } finally {
    if (scratch) rmSync(scratch, { recursive: true, force: true });
  }
}

const MOST_RUNS = 100;
const HOST_TIMEOUT_NOTE = 'The code host\'s checks could not be read, so this is what hobkin already knew.';
const MORE_RUNS_NOTE = 'The code host lists more check runs than were read, so only failures were kept from them.';

/**
 * The host's check runs at one commit, as gh gives them, and whether they are all of them. Null when they cannot be
 * read or the answer is not what GitHub sends.
 */
async function checkRunsAt(repo, commit, gh) {
  try {
    const data = JSON.parse(await gh(['api', '--method', 'GET', `repos/{owner}/{repo}/commits/${commit}/check-runs?per_page=${MOST_RUNS}`], repo));
    if (!Array.isArray(data?.check_runs)) return null;
    const all = Number.isSafeInteger(data.total_count) && data.total_count <= data.check_runs.length;
    return { runs: data.check_runs.filter(run => run && typeof run.name === 'string' && run.name && run.head_sha === commit), all };
  } catch {
    return null;
  }
}

/** The GitHub Actions workflow runs at one commit, by the check suite each one is, or null when they cannot be read. */
async function workflowRunsAt(repo, commit, gh) {
  try {
    const data = JSON.parse(await gh(['api', '--method', 'GET', `repos/{owner}/{repo}/actions/runs?head_sha=${commit}&per_page=${MOST_RUNS}`], repo));
    if (!Array.isArray(data?.workflow_runs)) return null;
    return new Map(data.workflow_runs.filter(flow => flow && Number.isSafeInteger(flow.check_suite_id) && typeof flow.event === 'string').map(flow => [flow.check_suite_id, flow]));
  } catch {
    return null;
  }
}

const isActions = run => run.app?.slug === 'github-actions';

/**
 * Where a check run ran, by what started it: `own` on the commit it is filed under, `elsewhere` on other content, or
 * `unplaced` when that cannot be read. A GitHub Actions workflow a pull request started checks out the pull request
 * merged with its base as that base was then, which the API does not name: the base a run lists is the pull request's
 * own, which can be older (spec 098). So such a run is never the commit's, and one started by `pull_request_target`
 * runs on the base. Any other check run is its app's word for the commit it names.
 */
function placeOf(run, flows) {
  if (!isActions(run)) return { place: 'own' };
  const flow = flows?.get(run.check_suite?.id);
  if (!flow) return { place: 'unplaced', why: 'its workflow run could not be read' };
  if (flow.event === 'pull_request_target') return { place: 'elsewhere', why: 'pull_request_target runs on its base' };
  if (flow.event.startsWith('pull_request')) return { place: 'elsewhere', why: 'a pull request merged with its base, which GitHub does not name' };
  return { place: 'own' };
}

/**
 * What is known at one commit: the ledger's results for its tree, after the code host's finished check runs there were
 * read and kept under that tree. Check runs of one name are one check: failed when one of them failed on the commit's
 * content; passed when every one of them that ran on that content passed, none could not be placed, and the host's list
 * was read whole. A run that says nothing of the commit, such as one unfinished or one of a pull request's merge, is
 * listed under `unknown` with why.
 */
function commitAndTreeOf(cwd, revision) {
  if (typeof revision !== 'string' || !revision || revision.startsWith('-')) return null;
  try {
    const lines = gitText(cwd, ['rev-parse', '--quiet', `${revision}^{commit}`, `${revision}^{tree}`]).split('\n');
    if (lines.length !== 2) return null;
    const [commit, tree] = lines;
    return TREE.test(commit) && TREE.test(tree) ? { commit, tree } : null;
  } catch {
    return null;
  }
}

export async function evidenceView(root, { slug, repo, revision, gh, now = Date.now() }) {
  const resolved = commitAndTreeOf(repo, revision);
  if (!resolved) throw Error(`No such commit in ${slug}: ${revision}.`);
  const { commit, tree } = resolved;
  const read = gh ? await checkRunsAt(repo, commit, gh) : null;
  const runs = read?.runs ?? [];
  const flows = runs.some(isActions) ? await workflowRunsAt(repo, commit, gh) : null;
  const unknown = [];
  const byName = new Map();
  for (const run of runs) {
    const { place, why } = placeOf(run, flows);
    const outcome = place === 'own' ? outcomeOfCheckRun(run) : null;
    const said = run.status === 'completed' ? run.conclusion ?? 'no conclusion' : run.status;
    if (!outcome) unknown.push(`${run.name} (${why ? `${said}: ${why}` : said})`);
    const check = `ci:${run.name}`.slice(0, MOST_CHECK);
    byName.set(check, [...(byName.get(check) ?? []), { run, outcome, place }]);
  }
  for (const [check, said] of byName) {
    const own = said.filter(entry => entry.place === 'own');
    const passes = read.all && own.length > 0 && own.every(entry => entry.outcome === 'passed') && !said.some(entry => entry.place === 'unplaced');
    const answer = own.find(entry => entry.outcome === 'failed') ?? (passes ? own[0] : null);
    if (!answer) continue;
    const kept = known(root, slug, { tree, check, clean: true }).results.find(result => result.source === 'ci');
    // The same result read twice is kept once.
    if (kept?.outcome !== answer.outcome || kept.head !== commit) recordEvidence(root, slug, { check, tree, outcome: answer.outcome, source: 'ci', head: commit, url: answer.run.html_url }, now);
  }
  const checks = evidenceAt(root, slug, tree).map(({ check, outcome, source, scope, at, url, command }) => defined({ check, outcome, source, scope, at, url, command }));
  const host = gh && !read ? HOST_TIMEOUT_NOTE : read && !read.all ? MORE_RUNS_NOTE : null;
  return { ok: true, commit, tree, checks, unknown, ...(host ? { host } : {}) };
}
