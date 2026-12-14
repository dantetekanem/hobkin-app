import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs, { existsSync, readFileSync, statSync } from 'node:fs';
import { basename, join } from 'node:path';
import { promisify } from 'node:util';
import { readOnce } from './one-read.mjs';
import { gitOrNothing, noteReadFailed } from './tree.mjs';

/**
 * TLA+ models as work mode reads them (_specs/050-tla-proofs). A model lives in its project at `_specs/tla/<area>/<Machine>.tla`, and its `\* models:`
 * comments name the files it models. Only the `hobkin proof check` process writes a run, as `<home>/proofs/<id>/result.json`: this file only
 * reads runs and matches them to a commit. hobkin's own checks start in `proof-checks.mjs`.
 */

const SPECS_FOLDER = '_specs/tla';
// The spec's sha256 as the check read it, so a run of an edit nobody committed counts for no commit.
const SPEC_HASH = 'specHash';
const SHORT_SHA = 7;
const LONGEST_LINE = 400;

const run = promisify(execFile);
const number = value => Number(value ?? 0).toLocaleString('en-US');

/** A spec as a sentence names it: its file name. */
export const specName = spec => basename(spec);

/** The TLA+ module name from `---- MODULE Name ----`, or null when none is found. */
export const moduleName = text => /^\s*-{4,}\s*MODULE\s+([A-Za-z0-9_]+)\s*-{4,}\s*$/m.exec(String(text))?.[1] ?? null;

/** The files a spec says it models, from each `\* models: a, b` comment. */
export const modeledFiles = text => [...String(text).matchAll(/^\s*\\\*\s*models:(.*)$/gm)]
  .flatMap(([, list]) => list.split(','))
  .map(path => path.trim().replace(/^\.\//, ''))
  .filter(Boolean);

/** The state machine names a spec explicitly declares, from each `\* machine: A` or `\* machines: A, B` comment. */
export const modeledMachines = text => [...String(text).matchAll(/^\s*\\\*\s*machines?:(.*)$/gim)]
  .flatMap(([, list]) => list.split(','))
  .map(name => name.trim())
  .filter(Boolean);

/**
 * Each result as last read, by its file, and the size and time it had then. Work mode reads every run on each tick, once for each project,
 * and a run of a real model keeps its whole state graph, tens of megabytes, so a result is parsed again only once its file changed, and kept
 * without the graph, which work mode never reads.
 */
const results = new Map();

/** A run's result, or null for a run still going, or one that never ended. */
function readResult(folder, id) {
  const file = join(folder, id, 'result.json');
  try {
    const { mtimeMs, size } = statSync(file);
    const held = results.get(file);
    if (held?.mtimeMs === mtimeMs && held.size === size) return held.result;
    const parsed = JSON.parse(readFileSync(file, 'utf8'));
    const { graph, ...result } = parsed && typeof parsed === 'object' ? parsed : {};
    const kept = parsed && typeof parsed === 'object' ? { ...result, id: result.id ?? id } : null;
    results.set(file, { mtimeMs, size, result: kept });
    return kept;
  } catch {
    results.delete(file);
    return null;
  }
}

const endOf = ({ finished, started }) => String(finished ?? started ?? '');

/** Every run that ended, newest first. */
export const readRuns = root => readOnce(`runs:${root}`, () => {
  const folder = join(root, 'proofs');
  if (!existsSync(folder)) return [];

  const ids = fs.readdirSync(folder, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => entry.name);
  const runs = ids.map(id => readResult(folder, id)).filter(Boolean);
  return runs.toSorted((first, second) => endOf(second).localeCompare(endOf(first)));
});

/** One spec as committed at `head`, read as bytes so its sha256 matches the file the check read. Null when git cannot show it. */
async function readSpec(repo, head, spec, hasCfg) {
  try {
    const read = async path => (await run('git', ['-C', repo, 'show', `${head}:${path}`], { encoding: 'buffer', maxBuffer: 16 * 1024 * 1024 })).stdout;
    const bytes = await read(spec);
    const text = bytes.toString('utf8');
    const digest = data => createHash('sha256').update(data).digest('hex');
    const cfgHash = hasCfg ? digest(await read(spec.replace(/\.tla$/, '.cfg'))) : undefined;
    const module = moduleName(text);
    const machines = modeledMachines(text);
    return {
      spec,
      sha256: digest(bytes),
      models: modeledFiles(text),
      ...(module ? { module } : {}),
      ...(machines.length ? { machines } : {}),
      ...(cfgHash ? { cfgHash } : {}),
    };
  } catch {
    noteReadFailed();
    return null;
  }
}

/** Each spec at a commit, with the sha256 of its committed bytes and the files it models. */
export async function specsAt(repo, head) {
  if (!head) return [];

  const listed = await gitOrNothing(repo, 'ls-tree', '-r', '--name-only', head, '--', SPECS_FOLDER);
  const files = new Set(listed.split('\n'));
  const specs = [...files].filter(path => path.endsWith('.tla'));
  // One at a time, because a survey already reads two branches at once, and each reads every spec at its head.
  const read = [];
  for (const spec of specs) read.push(await readSpec(repo, head, spec, files.has(spec.replace(/\.tla$/, '.cfg'))));
  return read.filter(Boolean);
}

/**
 * The specs at a change's head that model a file it touches, or that it edits, whether it edited the spec or its cfg, and which of the files it
 * touches each one names in `\* models:`.
 */
export async function modelsAt(repo, head, changed = []) {
  const touched = new Set(changed);
  const edits = spec => touched.has(spec) || touched.has(spec.replace(/\.tla$/, '.cfg'));
  return (await specsAt(repo, head))
    .filter(({ spec, models }) => edits(spec) || models.some(file => touched.has(file)))
    .map(({ spec, sha256, cfgHash, models, module, machines }) => ({
      spec,
      sha256,
      ...(cfgHash ? { cfgHash } : {}),
      ...(module ? { module } : {}),
      ...(machines?.length ? { machines } : {}),
      changed: edits(spec),
      covers: models.filter(file => touched.has(file)),
    }));
}

/**
 * The commits on a branch whose code its head still has, because every commit after them changed only TLA+ models. Empty when the head itself
 * changed code. A review of any of them still speaks for the head (`scoresHoldAt`).
 */
export async function sameCodeAs(repo, base, name) {
  const code = (await gitOrNothing(repo, 'rev-list', '--max-count=1', `${base}..${name}`, '--', '.', `:(exclude)${SPECS_FOLDER}`)).trim();
  if (!code) return [];
  const later = (await gitOrNothing(repo, 'rev-list', `${code}..${name}`)).split('\n').filter(Boolean);
  return later.length ? [code, ...later] : [];
}

/**
 * Whether scores given at `head` speak for a change as the survey read it: at that very commit, or at one whose code it still has. A model
 * written after the review moves the head and leaves alone the code the review scored.
 */
export const scoresHoldAt = (head, unit = {}) => Boolean(head && unit.sha) && (head === unit.sha || (unit.sameCode ?? []).includes(head));

const unfired = ({ actions }) => (Array.isArray(actions) ? actions : []).filter(({ count }) => !(count > 0)).map(({ name }) => name);

/** A run is evidence the model holds only when it ended `holds` and every action fired: an action that never fired checked nothing it guards. */
const counts = run => run.outcome === 'holds' && Array.isArray(run.actions) && run.actions.length > 0 && !unfired(run).length;

function stateOf(run) {
  if (!run) return 'unchecked';
  if (run.outcome === 'broken') return 'broken';
  return counts(run) ? 'holds' : 'unproven';
}

function whyNot(run) {
  if (run.outcome === 'broken') return run.broken ?? null;
  if (run.outcome === 'holds') return unfired(run).length ? `${unfired(run).join(', ')} never fired` : 'no action was counted';
  return run.message ?? `it was ${run.outcome ?? 'never finished'}`;
}

function tlcWords(run) {
  const rules = Array.isArray(run.rules) ? run.rules : [];
  const states = `${number(run.stats?.distinct)} states`;
  if (run.outcome === 'broken') return `TLC: ${run.broken ?? 'a rule'} breaks${run.traceLength ? ` in ${run.traceLength} steps` : ''}`;
  if (run.outcome !== 'holds') return `TLC did not finish: ${whyNot(run)}`;
  const held = rules.length ? `TLC: ${rules.filter(({ status }) => status === 'holds').length} of ${rules.length} hold in ${states}` : `TLC: holds in ${states}`;
  return counts(run) ? held : `${held}, but ${whyNot(run)}`;
}

function tlapsWords({ proof }) {
  const steps = proof?.strict && Array.isArray(proof.obligations) ? proof.obligations : [];
  return steps.length ? `TLAPS: ${steps.filter(({ status }) => status === 'proved').length} of ${steps.length}, strict` : null;
}

/** What a run showed, in the line a proof score's evidence takes. */
export function lineOf(run) {
  const where = run.head ? `at ${run.head.slice(0, SHORT_SHA)}` : null;
  const parts = [tlcWords(run), tlapsWords(run), where].filter(Boolean);
  return parts.join(' · ').slice(0, LONGEST_LINE);
}

function factOf(spec, run, extra = {}) {
  const state = stateOf(run);
  if (!run) return { spec, state, ...extra };
  const why = state === 'holds' ? null : whyNot(run);
  return { spec, state, ...extra, run: run.id, ...(why ? { why } : {}), line: lineOf(run) };
}

/**
 * What the runs say of each spec a change's survey found covering it, at that change's head: `holds`, `broken`, `unproven` (it ran and ended
 * otherwise, or an action never fired) or `unchecked`. A run counts only at that head and on the spec committed there, and one that broke there
 * outweighs one that held.
 */
const positive = value => Number.isInteger(value) && value > 0;
const stepDone = (run, id) => Array.isArray(run.steps) && run.steps.some(step => step.id === id && step.state === 'done');

/** Whether strict TLAPS proved every step of the run's proof, and it had steps to prove. */
const proved = ({ proof }) => proof?.strict === true && proof.proved === true && proof.exitCode === 0
  && Array.isArray(proof.obligations) && proof.obligations.length > 0
  && proof.obligations.every(obligation => obligation.status === 'proved');

/**
 * Why a run does not verify its spec as committed at `head`, in words that follow the spec's name, or null when it does: SANY parsed it and TLC
 * checked it there on a clean checkout with its own cfg, every action fired, every rule held, and, when the spec has a proof (`proves`), strict
 * TLAPS proved every step. The first thing wrong is the one said.
 */
export function whyNotVerified(run, { head, spec, cfgHash, proves }) {
  if (!run?.finished) return 'did not finish its check';
  if (run.outcome === 'broken') return `breaks: ${run.broken ?? 'a rule'}`;
  if (run.outcome !== 'holds') return `did not hold: ${run.message ?? `it was ${run.outcome ?? 'never finished'}`}`;
  if (!cfgHash || run.cfgHash !== cfgHash || run.cfg !== spec.replace(/\.tla$/, '.cfg')) return 'was not checked with its own committed cfg';
  if (run.checkedHead !== head) return 'was not checked on the clean commit that lands';
  if (!stepDone(run, 'parse') || !stepDone(run, 'check')) return 'was not parsed and checked to the end';
  if (!counts(run) || !run.actions.every(action => positive(action.count))) return unfired(run).length ? `checked nothing ${unfired(run).join(', ')} guards: ${unfired(run).join(', ')} never fired` : 'counted no action';
  if (!Array.isArray(run.rules) || !run.rules.some(rule => ['invariant', 'property'].includes(rule.kind))) return 'checks no invariant or property';
  if (!run.rules.every(rule => rule.status === 'holds')) return 'left a rule that does not hold';
  if (run.tlcExitCode !== 0 || !positive(run.stats?.distinct) || !positive(run.stats?.generated) || run.stats?.queue !== 0) return 'did not hold: TLC did not end cleanly with every state explored';
  if (proves && (!stepDone(run, 'prove') || !proved(run))) return 'has a proof that is not proved under strict TLAPS';
  return null;
}

export const formalRun = (run, head, spec, cfgHash) => !whyNotVerified(run, { head, spec, cfgHash, proves: true });

export function modelFacts(runs, { slug, head, specs = [] }) {
  return specs.map(({ spec, sha256, cfgHash, changed = false }) => {
    const here = runs.filter(run => run.project === slug && run.spec === spec && run.head === head && run[SPEC_HASH] === sha256);
    const broken = here.find(run => run.outcome === 'broken');
    const formal = !broken && here.find(run => formalRun(run, head, spec, cfgHash));
    const speaking = broken ?? formal ?? here.find(counts) ?? here[0];
    return factOf(spec, speaking, { changed, ...(formal ? { formal: true } : {}) });
  });
}

/** The same for a change as the survey left it, reading the runs only when a model covers it. */
export const changeModels = (root, slug, unit = {}) => (unit.models?.length ? modelFacts(readRuns(root), { slug, head: unit.sha, specs: unit.models }) : []);

/**
 * The latest run of one spec as the default branch has it: a run made for no item, at any commit of that same spec, such as hobkin's weekly
 * recheck or the look's own check. `runs` is newest first, as `readRuns` reads them.
 */
export const latestMainRun = (runs, { slug, spec, sha256 }) => runs
  .find(run => run.project === slug && !run.item && run.spec === spec && run[SPEC_HASH] === sha256) ?? null;

/** What the latest run on the default branch says of each spec there. */
export const mainFacts = (runs, { slug, specs = [] }) => specs.map(({ spec, sha256 }) => factOf(spec, latestMainRun(runs, { slug, spec, sha256 })));
