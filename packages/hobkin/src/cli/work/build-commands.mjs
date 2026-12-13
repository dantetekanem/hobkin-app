/**
 * The commands for how Work builds and checks (097-build-pulse, 098-check-evidence): `work build` and `work checks`
 * choose, `work evidence` reads what is known of a commit's checks, and `work pulse` compares the two ways of building.
 */
import { pulseRecords } from './build-pulse-run.mjs';
import { BUILD_ARMS, CHECK_MODES, buildSetting, checksMode, setBuild, setChecks } from './build-settings.mjs';
import { reply } from './controls.mjs';
import { evidenceView } from './evidence.mjs';
import { readRecords } from './metrics.mjs';
import { findProject } from './names.mjs';
import { paths, tokenEvents } from './store.mjs';
import { ghWithin } from './unmerged.mjs';

const HOST_TIMEOUT_MS = 20000;

/** `[value] [--project slug]`, in either order. */
function chosenFrom(args, usage) {
  const words = [...args];
  const at = words.indexOf('--project');
  const reference = at < 0 ? null : words.splice(at, 2)[1];
  if (at >= 0 && !reference) throw Error(usage);
  if (words.length > 1) throw Error(usage);
  return { value: words[0] ?? null, reference };
}

const BUILD_SAYS = {
  classic: 'the directions every run read before, and no line from hobkin while it works',
  pulse: 'the short page, with a line from hobkin when something is missing at the moment it matters',
  split: 'each item in one of the two by its id, so they can be compared',
};
const CHECKS_SAYS = {
  again: 'every reader runs its own checks, as before',
  once: 'a check that passed in a clean checkout for the same content is read and not run again',
  hosted: 'as once, and the review runs no test in its own checkout: what the code host did not answer stays unknown',
};

function choice(root, args, { name, allowed, says, read, write }) {
  const usage = `Usage: hobkin work ${name} [${allowed.join(' | ')}] [--project slug]. Say one of: ${allowed.join(', ')}.`;
  const { value, reference } = chosenFrom(args, usage);
  const project = reference ? findProject(root, reference) : null;
  if (value !== null && !allowed.includes(value)) throw Error(usage);
  if (value !== null) write(root, value, { slug: project?.slug ?? null });
  const now = read(root, project?.slug ?? null);
  const where = project ? project.slug : 'Work';
  return reply(`${where} ${value === null ? 'is on' : 'is now on'} ${now}: ${says[now]}.`, { [name]: now, ...(project ? { project: project.slug } : {}) });
}

export const buildCommand = (root, args) => choice(root, args, { name: 'build', allowed: BUILD_ARMS, says: BUILD_SAYS, read: buildSetting, write: setBuild });

export const checksCommand = (root, args) => choice(root, args, { name: 'checks', allowed: CHECK_MODES, says: CHECKS_SAYS, read: checksMode, write: setChecks });

/** `work evidence <project> <commit>`: what is known of that commit's checks, after reading the code host's. */
export async function evidenceCommand(root, [reference, revision = 'HEAD'], { gh = ghWithin(HOST_TIMEOUT_MS) } = {}) {
  const project = findProject(root, reference);
  const repo = project.path ?? paths(root, project.slug).clone;
  return evidenceView(root, { slug: project.slug, repo, revision, gh });
}

const DAY_MS = 86400000;
// What hobkin saw a run do, each as the words the comparison prints. A fact counts only in the runs it applied to.
const FACT_SAYS = {
  skillBeforeEdit: "read the language's skill before the first edit",
  specBeforeCode: 'wrote the spec before the code',
  modelBeforeGoverned: 'opened the model before the code it governs',
  redBeforeCode: 'saw a test fail before changing code',
  redThenGreen: 'saw a test fail, then pass',
  modelChecked: 'checked the model it changed',
  lookBeforeOutcome: 'looked at the change running before recording it',
};

const count = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const middle = numbers => [...numbers].sort((a, b) => a - b)[Math.floor((numbers.length - 1) / 2)];

/**
 * Each run hobkin settled as the one that made its item's work, as `<project> <item> <run>`: when a run ends with its item
 * finished, the director names the run on the item (`producingRunId`). The item's log keeps each time it did, so a run
 * stays finished when its item is started again later.
 */
function settledRuns(root, slugs) {
  const settled = new Set();
  for (const slug of slugs.filter(name => /^[A-Za-z0-9][\w.-]*$/.test(name))) {
    for (const event of readRecords(paths(root, slug).items, `the items of ${slug}`, [])) {
      if (typeof event?.id === 'string' && typeof event.producingRunId === 'string' && event.producingRunId) settled.add(`${slug} ${event.id} ${event.producingRunId}`);
    }
  }
  return settled;
}

// A build run is named on its item by the director's id for it, which ends with the run's own.
const settledAs = record => `${record.slug} ${record.item?.id} work:${record.slug}:do:${record.run}`;

/**
 * One arm's runs as counts: how many, how many finished, each fact, each line said, and what a run spent. A run the pulse
 * never watched, such as one on another engine, says nothing of how it was built, so it is only counted as such. A run
 * finished when hobkin settled it as the run that made its item's work, whatever the run recorded of itself.
 */
function countsOf(records, spent, settled) {
  const runs = records.filter(record => record.measures && typeof record.measures === 'object');
  const facts = {};
  for (const fact of Object.keys(FACT_SAYS)) {
    const applied = runs.filter(record => typeof record.measures?.[fact] === 'boolean');
    if (applied.length) facts[fact] = { seen: applied.filter(record => record.measures[fact]).length, of: applied.length };
  }
  const signals = {};
  for (const line of runs.flatMap(record => (Array.isArray(record.signals) ? record.signals : []))) {
    const kept = signals[line.signal] ??= { said: 0, followed: 0, of: 0 };
    kept.said += 1;
    // Only a line that asks for something can be followed.
    if (typeof line.followed === 'boolean') {
      kept.of += 1;
      if (line.followed) kept.followed += 1;
    }
  }
  const tokens = runs.map(record => spent.get(`${record.slug} ${record.item?.id} ${record.startedAt}`)).filter(Number.isFinite);
  return {
    runs: runs.length,
    ...(records.length > runs.length ? { unwatched: records.length - runs.length } : {}),
    finished: runs.filter(record => settled.has(settledAs(record))).length,
    facts,
    coldStretches: runs.reduce((sum, record) => sum + (Number(record.measures?.coldStretches) || 0), 0),
    signals,
    ...(tokens.length ? { tokens: { runs: tokens.length, median: middle(tokens) } } : {}),
  };
}

function armLines(name, arm) {
  return [
    `${name}: ${count(arm.runs, 'run')}, ${arm.finished} finished${arm.unwatched ? `, and ${arm.unwatched} not watched (on another engine, or ended before its first tool call)` : ''}`,
    ...Object.entries(arm.facts).map(([fact, { seen, of }]) => `  ${FACT_SAYS[fact]}: ${seen} of ${of}`),
    `  stretches of edits with no check: ${arm.coldStretches}`,
    ...Object.entries(arm.signals).map(([signal, { said, followed, of }]) => `  said ${signal} ${count(said, 'time')}${of ? `, followed ${followed} of ${of}` : ''}`),
    ...(arm.tokens ? [`  fresh tokens for a run, the middle of ${arm.tokens.runs}: ${arm.tokens.median}`] : []),
  ];
}

/**
 * `work pulse [--project slug] [--days n]`: the two ways of building side by side, from what hobkin saw each run do and never from
 * what a report says. Only ordinary builds are compared, since a review, a rebase and a readiness check have another order of work.
 */
export function pulseCommand(root, args, { now = Date.now() } = {}) {
  const usage = 'Usage: hobkin work pulse [--project slug] [--days n], where days is a number above 0.';
  const words = [...args];
  const take = flag => {
    const at = words.indexOf(flag);
    if (at < 0) return null;
    const [, value] = words.splice(at, 2);
    if (!value) throw Error(usage);
    return value;
  };
  const reference = take('--project');
  const days = take('--days');
  if (words.length || (days !== null && !(Number(days) > 0))) throw Error(usage);
  const project = reference ? findProject(root, reference) : null;

  const records = pulseRecords(root, { ...(project ? { slug: project.slug } : {}), ...(days === null ? {} : { since: now - Number(days) * DAY_MS }) })
    .filter(record => !Array.isArray(record.parts) || record.parts.includes('order'));
  const spent = new Map(tokenEvents(root).filter(event => event.lane === 'do' && !event.estimated).map(event => [`${event.slug} ${event.item} ${event.startedAt}`, event.tokens]));
  const settled = settledRuns(root, [...new Set(records.map(record => record.slug))]);
  const arms = Object.fromEntries(['classic', 'pulse']
    .map(name => [name, records.filter(record => record.arm === name)])
    .filter(([, runs]) => runs.length)
    .map(([name, runs]) => [name, countsOf(runs, spent, settled)]));

  const where = project ? ` on ${project.slug}` : '';
  const lines = Object.entries(arms).flatMap(([name, arm]) => armLines(name, arm));
  return reply(lines.length ? lines.join('\n') : `No build has been watched${where} yet.`, { arms, ...(project ? { project: project.slug } : {}) });
}
