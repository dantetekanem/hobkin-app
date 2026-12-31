import { createHash } from 'node:crypto';
import { join } from 'node:path';
import { atomicJson } from '../config.mjs';
import { openDecisions } from '../decisions.mjs';
import { dropReport, readReport, saveReport } from '../reports.mjs';
import { readBar } from './bar.mjs';
import { scoresOf } from './classified.mjs';
import { whyWorkModeWaits } from './controls.mjs';
import { leftToTheUser } from './improve.mjs';
import { oneRead } from './one-read.mjs';
import { improvingOn, raiseWords, ratingsView } from './raise.mjs';
import { readItems, readJson, readMode, readProject } from './store.mjs';
import { needOf } from './yolo-parts.mjs';
import { AFTER_DEPLOY_MINUTES, askedOf, deployOf, deployWords, holdsOf, inboxTurn, kindWords, landingReasons, READINGS, readLedger, waitingToMerge, whoseTurn } from './yolo-pass.mjs';
import { landingRefused } from './yolo-land.mjs';
import { pullNoted } from './yolo-pulls.mjs';
import { floorsOf } from './yolo-rules.mjs';
import { readYolo, yoloView } from './yolo.mjs';

/**
 * YOLO mode's report on each project, in Reports beside the routines' reports: whether the project is ready, or what holds it and what Hobkin
 * is doing about it, the plan, what will merge at what rate and why the rest asks the user, what pulls its ratings down and what Hobkin is
 * building to raise them, and what merged and deployed, by day, from the ledger. Each project has one. It is written after the owner's pass and
 * after a deploy's reading, and only when its words changed. A change writes it under a new id, so it reads as new and gets a short version of
 * its own, and the one it replaces goes.
 */

const SHORT_SHA = 7;
const FINISHED = ['branch', 'pr'];
const indexPath = root => join(root, 'work', 'yolo-reports.json');
const readIndex = root => readJson(indexPath(root), null)?.projects ?? {};
const digestOf = body => createHash('sha256').update(body).digest('hex');
const twoDigits = number => String(number).padStart(2, '0');
const dayOf = at => {
  const date = new Date(at);
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
};
function kindsWords(kinds) {
  const words = kinds.map(kind => kindWords[kind]);
  return words.length > 1 ? `${words.slice(0, -1).join(', ')} or ${words.at(-1)}` : words[0];
}

// What Hobkin is doing about a project getting ready. Work that landed leaves each part to say what it waits for.
const workWords = {
  none: 'Hobkin files its readiness work on the next pass.',
  queued: 'Its readiness work is queued to run.',
  running: 'Its readiness work is running now.',
  waiting: 'Its readiness work is finished, and its branch waits to merge.',
  closed: 'Its readiness work closed without landing. Check again on the YOLO page to run it once more.',
  held: 'Its readiness work is held, since its runs made no progress. Check again on the YOLO page starts it once more.',
};

const handedStep = (part, handed) => part.state === 'user' && handed.has(part.action);
const partNeed = (part, handed) => handedStep(part, handed) ? `${part.line} — handed to Hobkin; no resolution recorded.` : needOf(part);
const partLine = (part, handed) => `${part.label}: ${partNeed(part, handed)}${part.pr ? ` ${part.pr}` : ''}`;
const listed = lines => lines.map(line => `- ${line}`).join('\n');

function readinessBlocks({ ready, needs, parts, work }, { handed, readinessHeld }) {
  // A part no readiness run recorded only waits for one, so it says nothing yet, and Hobkin works the models part out itself.
  const pending = parts.filter(part => (part.recorded || part.name === 'models') && part.state !== 'done' && !part.blocks);
  // Several parts may wait on one action. Do not repeat the action or hide a separate gap (or a different PR).
  const grouped = Map.groupBy(pending, part => part.action ? JSON.stringify([part.action, part.state, part.line, part.pr]) : part.name);
  const improving = [...grouped.values()].map(group => {
    const label = group.map(part => part.label).join(', ');
    return partLine({ ...group[0], label }, handed);
  });
  const still = improving.length ? [`Optional setup as last recorded, holding nothing back:\n\n${listed(improving)}`] : [];
  if (ready) return still;
  const doing = workWords[work === 'queued' && readinessHeld ? 'held' : work];
  const holding = needs.map(need => {
    const part = parts.find(part => `${part.label}: ${needOf(part)}` === need);
    return part ? `${part.label}: ${partNeed(part, handed)}` : need;
  });
  return [`## What holds it\n\n${listed(holding)}`, ...(doing ? [doing] : []), ...still];
}

const sentence = text => (/[.!?]$/.test(text) ? text : `${text}.`);

// What a deploy path not set up yet waits on: the user's step, their merge, or Hobkin's own work or next check, in the part's line.
function deployWaits(part, handed) {
  const { state, line, pr } = part;
  if (handedStep(part, handed)) return partNeed(part, handed);
  if (state === 'user') return `It waits on you: ${sentence(line)}`;
  if (state === 'pr') return pr ? `Its PR waits for your merge: ${pr}` : 'Its branch waits to merge.';
  return sentence(line);
}

// What a change is held to before it lands, by whether Hobkin can run the project's own tests itself.
function testsPlan(tests) {
  if (tests?.state === 'unknown' && tests.endedWell) return 'Hobkin can count no test in what its test script prints, so one lands by its rating and the readiness record, once that script ends well on the very commit that would land.';
  if (tests?.state === 'unknown') return `Hobkin could not run its tests itself, so one lands by its rating and the readiness record. ${tests.line}`;
  return 'Before one lands, Hobkin runs the project\'s own tests on the very commit that would land, and one that fails lands nothing.';
}

function planBlock({ name, active, parts, rules }, { handed, tests }) {
  const deploy = parts.find(part => part.name === 'deploy');
  const deploys = {
    'handed on': `The main agent deploys each one by its deploy path and watches the monitoring for ${AFTER_DEPLOY_MINUTES} minutes: ${deploy.line}`,
    'nothing deploys': deployWords['nothing deploys'],
    'no deploy path': `Nothing is deployed until its deploy path is set up. ${deployWaits(deploy, handed)}`,
  };
  const plan = [
    `Hobkin merges a small change on ${name} by itself once its review rates it ${rules.lowestRate} or more: ${kindsWords(rules.kinds)}.`,
    testsPlan(tests),
    'One that waits only for what its own agent can put right, such as a low score or a failing test, goes back to it, twice at most.',
    `At most ${rules.mergesAPass === 1 ? 'one change merges' : `${rules.mergesAPass} changes merge`} on ${name} a pass, at the commit its review scored.`,
    deploys[deployOf({ parts: { deploy } }, true)],
    rules.holdAfterRegression
      ? `After a deploy that shows a regression, only Hobkin's own work to improve ${name} merges until its readiness is checked again.`
      : 'A deploy that shows a regression holds nothing back, since you turned that hold off.',
    ...(rules.mergePulls
      ? [
        'A change waiting on its own pull request merges there the same way, once every check on its commit passed and nothing on the code host holds it.',
        `Still asks you: a feature, a change its review could not place, one still under ${rules.lowestRate} or under a floor after that, and a pull request someone else opened.`,
      ]
      : [`Still asks you: a feature, a change its review could not place, one still under ${rules.lowestRate} or under a floor after that, and every PR.`]),
  ];
  return `## ${active ? 'The plan' : 'The plan when active'}\n\n${listed(plan)}`;
}

function nextFor({ reasons, lastPull, refused, item }, { active }) {
  const known = [...reasons, ...(lastPull && !reasons.includes(lastPull) ? [`last code-host check: ${lastPull}`] : [])];
  if (known.length) return `Not eligible for automatic merge: ${sentence(known.join('; '))}`;
  if (!active) return 'Meets recorded change requirements, but YOLO mode is not active.';
  if (refused) return `Each pass tries to land it, and ${sentence(refused)}`;
  return item.state === 'pr' ? 'Eligible subject to fresh code-host checks and the pass limit.' : 'Eligible subject to the final merge checks and pass limit.';
}

function changeLine(change, project) {
  const { item, models, turn } = change;
  const { kind, rate } = item.review?.scores ? scoresOf(item.review, models) : {};
  const what = kind ? `${kindWords[kind]} rated ${rate}` : 'no review yet';
  return [`"${item.title}": ${what}.`, nextFor(change, project), raiseWords(item, turn)].filter(Boolean).join(' ');
}

// What may merge first, then what cannot and every known reason why, then what is back with its agent, which waits for nobody else meanwhile.
function changesBlock(project, { waits, changes, back }) {
  const blocked = change => change.reasons.length || change.lastPull || change.refused;
  const ordered = [...changes.filter(change => !blocked(change)), ...changes.filter(blocked)];
  return [
    '## Changes waiting to merge',
    `Your rate is ${project.rules.lowestRate}.${waits ? ` Nothing merges while ${waits}.` : ''}`,
    changes.length ? listed(ordered.map(change => changeLine(change, project))) : `Nothing waits to merge on ${project.name}.`,
    ...(back.length ? [`Back with ${back.length === 1 ? 'its agent' : 'their agents'} to be raised:`, listed(back.map(({ title, raiseAsked }) => `"${title}": ${sentence(raiseAsked.needs.join('; '))}`))] : []),
  ].join('\n\n');
}

const capital = word => word[0].toUpperCase() + word.slice(1);
/** What its reviews asked for, not who did: the Reviewer wrote some of it, and Hobkin's own rules the rest. */
function askWords({ do: what, times }, missed) {
  if (missed === 1) return ` What would raise it: ${sentence(what)}`;
  return ` What would raise ${times > 1 ? times : 'one'} of them: ${sentence(what)}`;
}

/** Each score that missed the lowest the user takes, the most missed first, with what its reviews asked for most. */
function ratingsBlock({ ratings }) {
  const heading = '## What pulls its ratings down';
  if (!ratings) return `${heading}\n\nNo change was rated here yet.`;
  const { rated, clear, criteria } = ratings;
  const met = `${clear || 'None'} of the last ${rated === 1 ? 'one change' : `${rated} changes`} rated met your rate and every floor.`;
  if (!criteria.length) return `${heading}\n\n${met}`;
  const lines = criteria.map(({ name, needs, missed, average, asks: [most] }) =>
    `${capital(name)} missed its floor of ${needs} in ${missed} of ${rated}, averaging ${average}.${most ? askWords(most, missed) : ''}`);
  return `${heading}\n\n${met}\n\n${listed(lines)}`;
}

const improvingWords = {
  open: 'queued to be built',
  stuck: 'queued to be built', // An older record's word for open work, which runs again like it.
  doing: 'an agent is building it now',
  waiting: 'it waits on you',
  branch: 'finished, and Changes waiting to merge says what it waits for',
  pr: 'finished, and Changes waiting to merge says what it waits for',
};
const NEXT_RAISE = 'Nothing right now. Hobkin files the next one from a test or a model that fails on the default branch, or from a score that three new ratings missed.';

/** The work Hobkin filed to raise the project that has not landed yet, and with none, where the next comes from or why none does. */
function improvingBlock({ slug, improving }, { waits, skipped }) {
  const heading = '## What Hobkin is building to raise it';
  if (!improving.length) return `${heading}\n\n${waits ? `Nothing right now, and Hobkin files nothing new while ${waits}.` : NEXT_RAISE}`;
  const stands = ({ item, state }) => (state === 'open' && skipped.includes(`item:${slug}:${item}`) ? 'set aside in the queue, so nobody is on it' : improvingWords[state]);
  return `${heading}\n\n${listed(improving.map(work => `"${work.title}": ${stands(work)}.`))}`;
}

// The latest reading of the monitoring after the merge's deploy says how it went, and with none yet, where its deploy stands.
function deployedWords(merge, reading) {
  if (!reading) return deployWords[merge.deploy];
  const saw = names => names.map(name => reading.after[name].saw).filter(Boolean).join(' ');
  if (reading.regressed.length) return `Problem after its deploy: ${saw(reading.regressed)}`;
  if (READINGS.every(name => reading.after[name].notApplicable)) return 'It deployed and is live, with no monitoring to watch.';
  return `It deployed and held for ${reading.after.minutes} minutes: ${saw(READINGS)}`;
}

function mergeLine(merge, readingByItem) {
  const what = `${kindWords[merge.kind]} rated ${merge.rate}, at ${merge.head.slice(0, SHORT_SHA)}`;
  return `"${merge.title}": ${what}. ${deployedWords(merge, readingByItem.get(merge.item))}`;
}

function lastReadingByItem(ledger) {
  const map = new Map();
  for (const line of ledger) {
    if (line.after) map.set(line.item, line);
  }
  return map;
}

// Newest day first, and the newest merge first within it.
function mergedBlock(name, ledger) {
  const merges = [];
  const readingByItem = new Map();
  for (const line of ledger) {
    if (line.target) merges.push(line);
    if (line.after) readingByItem.set(line.item, line);
  }
  if (!merges.length) return `## Merged and deployed\n\nNothing has merged by itself on ${name} yet.`;
  merges.reverse();
  const days = [...Map.groupBy(merges, merge => dayOf(merge.at))].map(([day, onDay]) => {
    const lines = onDay.map(merge => mergeLine(merge, readingByItem));
    return `### ${day}\n\n${listed(lines)}`;
  });
  return `## Merged and deployed\n\n${days.join('\n\n')}`;
}

function reportText(project, facts) {
  const { name, ready, on, active } = project;
  let status = `on for ${name}`;
  if (!facts.yolo.on) status = 'off globally';
  else if (!on) status = `off on ${name}`;
  else if (active) status = `active on ${name}`;
  const readiness = `${name} is ${ready ? 'ready' : 'not ready'}`;
  const paused = facts.waits && on && facts.yolo.on ? `; ${facts.waits}` : '';
  const headline = `Useful: YOLO mode is ${status}; ${readiness}${paused}.`;
  const blocks = [
    headline,
    ...readinessBlocks(project, facts),
    planBlock(project, facts),
    changesBlock(project, facts),
    ratingsBlock(project),
    improvingBlock(project, facts),
    mergedBlock(name, facts.ledger),
  ];
  return `${blocks.join('\n\n')}\n`;
}

/**
 * Each finished local branch waiting on a project, with why it keeps asking the user or null when it may merge by itself, read as the pass reads
 * it. On a project still getting ready, it is what the change would meet once the project is ready.
 */
function waitingChanges(root, yolo, now, { report = false } = {}) {
  const landing = landingReasons(root);
  return waitingToMerge(root, now)
    .filter(({ item }) => ['branch', 'pr'].includes(item.state))
    .map(({ row, item, unit }) => {
      const { asked, models } = askedOf(root, { yolo, landing, row, item, unit, now });
      const readiness = { ...asked.readiness, ready: true };
      // A pull request the code host held back at the last pass says why, while the survey reads the same commit.
      const lastPull = item.state === 'pr' ? pullNoted(item, unit) : null;
      const refused = item.state === 'branch' ? landingRefused(item, unit) : null;
      // The project's own readiness work is rated and merges while its project is still getting ready, so it says that it is.
      const change = { slug: row.slug, item: row.review ? item : { ...item, review: null }, models, ...(asked.ownReadiness ? { readiness: true } : {}) };
      if (!report) {
        const holds = holdsOf({ ...asked, models, readiness });
        const held = holds.next().value;
        // Unchecked models and missing models are handled by Hobkin/its agent once rated, so they keep no rating away.
        const needsReview = held?.needsReview && !lastPull && (held.again || Array.from(holds).every(hold => hold.needsReview || hold.model || hold.hobkin));
        const reviewHead = needsReview && /^[0-9a-f]{40}$/.test(unit?.sha ?? '') ? unit.sha : undefined;
        const turn = inboxTurn({ yolo, asked, models, lastPull, refused });
        return { ...change, why: held?.why ?? lastPull ?? refused, setting: held?.setting ?? null, reviewHead, turn };
      }
      // Project-wide conditions are shown once at the top. Read every change-specific reason, even when the first is the PR switch.
      const changeOnly = { ...asked, yolo: { ...yolo, on: true }, on: true, project: { prMode: asked.project?.prMode }, models, readiness };
      const holds = [...holdsOf(changeOnly)];
      return { ...change, reasons: [...new Set(holds.map(hold => hold.why))], turn: whoseTurn({ asked: changeOnly, models, holds }), lastPull, refused };
    });
}

function changeFact({ item, models, why, setting, reviewHead, readiness, turn }) {
  const { kind, rate } = item.review?.scores ? scoresOf(item.review, models) : {};
  return {
    item: item.id,
    title: item.title,
    kind: kind ? kindWords[kind] : null,
    rate: rate ?? null,
    why,
    setting,
    ...(reviewHead ? { reviewHead } : {}),
    ...(readiness ? { readiness } : {}),
    ...(turn && turn !== 'user' ? { turn } : {}),
  };
}

// `held` is what the latest reading after its deploy showed: true when it held, false on a regression, null with no reading yet.
function mergeFact(merge, readingByItem) {
  const reading = readingByItem.get(merge.item);
  const held = reading ? !reading.regressed.length : null;
  const { at, item, title, kind, rate, head } = merge;
  return { at, item, title, kind: kindWords[kind], rate, head: head.slice(0, SHORT_SHA), deploy: deployedWords(merge, reading), held };
}

/**
 * What pulls a project's ratings down, and the work under way to raise it. Work that is finished says whether it is the user's now (`yours`), so
 * the window does not have to tell that from the words of what it waits for.
 */
function raisingOn(root, { slug, rules }, left) {
  const improving = improvingOn(root, slug).map(work => (FINISHED.includes(work.state) ? { ...work, yours: left.has(`${slug}:${work.item}`) } : work));
  return { ratings: ratingsView(root, slug, { floors: floorsOf(rules), lowestRate: rules.lowestRate }), improving };
}

/**
 * YOLO mode as Work status carries it: `yoloView`, and on each project what waits to merge there, as its report says it, with its kind, its rate
 * and why it asks the user, or null when it merges on the next pass, what pulls its ratings down, the work under way to raise it, and what merged
 * by itself, newest first, with what became of its deploy. `waits` says why nothing merges by itself anywhere while work mode is off or paused.
 */
export function yoloStatus(root, now = Date.now()) {
  const { view, changes, mode } = oneRead(() => {
    const mode = readMode(root);
    const { projects, ...rest } = yoloView(root);
    const left = leftToTheUser(root, now);
    const view = { ...rest, projects: projects.map(project => ({ ...project, ...raisingOn(root, project, left) })) };
    return { view, changes: waitingChanges(root, view, now), mode };
  });
  const ledger = readLedger(root);
  const readingByItem = lastReadingByItem(ledger);
  const mergesBySlug = new Map();
  for (const line of ledger) {
    if (!line.target) continue;
    let list = mergesBySlug.get(line.slug);
    if (!list) {
      list = [];
      mergesBySlug.set(line.slug, list);
    }
    list.push(line);
  }
  const changesBySlug = Map.groupBy(changes, ({ slug }) => slug);
  const projects = view.projects.map(project => ({
    ...project,
    changes: (changesBySlug.get(project.slug) ?? []).map(changeFact),
    merged: (mergesBySlug.get(project.slug) ?? []).toReversed().map(merge => mergeFact(merge, readingByItem)),
  }));
  // Whether YOLO mode takes a change waiting on its pull request at all (`yolo-pulls.mjs`), so the window says what it does.
  return { ...view, waits: whyWorkModeWaits(mode, now), pullRequests: projects.some(({ rules }) => rules.mergePulls), projects };
}

/**
 * Writes each project's report again where its words changed, or only `slug`'s, and answers what it wrote. Existing reports also reflect the
 * switch being turned off; a project never turned on gets none. Called after the owner's pass and after a deploy's reading.
 */
export function writeYoloReports(root, { slug = null, now = Date.now() } = {}) {
  const mode = readMode(root);
  if (mode.automaticYoloReports === false) return [];
  const yolo = readYolo(root, mode);
  const before = readIndex(root);
  // The same survey and proof results serve every project and change. End the read before saving any report.
  const { projects, changes } = oneRead(() => {
    const projects = yoloView(root).projects.filter(project => {
      const named = !slug || project.slug === slug;
      return named && ((yolo.on && project.on) || before[project.slug]);
    }).map(project => ({ ...project, ...raisingOn(root, project, new Set()) }));
    return { projects, changes: projects.length ? waitingChanges(root, yolo, now, { report: true }) : [] };
  });
  if (!projects.length) return [];
  const ledger = readLedger(root);
  const ledgerBySlug = Map.groupBy(ledger, line => line.slug);
  const changesBySlug = Map.groupBy(changes, change => change.slug);
  const waits = whyWorkModeWaits(mode, now);
  const handed = new Set(openDecisions(root).filter(decision => decision.handedAt).map(decision => decision.id));
  const at = new Date(now).toISOString();
  const written = [];
  for (const project of projects) {
    const hold = waits ?? (readProject(root, project.slug)?.paused ? `${project.name} is paused` : null);
    const active = yolo.on && project.on && project.ready && !hold;
    const items = readItems(root, project.slug);
    const facts = {
      yolo,
      waits: hold,
      handed,
      skipped: mode.queueSkipped,
      tests: readBar(root, project.slug)?.tests,
      readinessHeld: items.find(({ id }) => id === project.item)?.workCheckpoint?.held === true,
      changes: changesBySlug.get(project.slug) ?? [],
      back: items.filter(({ raiseAsked, state }) => raiseAsked && ['open', 'doing'].includes(state)),
      ledger: ledgerBySlug.get(project.slug) ?? [],
    };
    const body = reportText({ ...project, active }, facts);
    const digest = digestOf(body);
    if (before[project.slug]?.digest === digest) continue;

    const id = `yolo:${project.slug}:${at}:${digest.slice(0, 8)}`;
    saveReport(root, id, body);
    written.push({ slug: project.slug, entry: { id, title: `YOLO mode on ${project.name}`, at, digest } });
  }
  if (!written.length) return [];

  // Read again just before writing, so a report another process wrote meanwhile for another project keeps its place.
  const entries = Object.fromEntries(written.map(({ slug: project, entry }) => [project, entry]));
  atomicJson(indexPath(root), { projects: { ...readIndex(root), ...entries } });
  for (const { slug: project, entry } of written) {
    const replaced = before[project]?.id;
    if (replaced && replaced !== entry.id) dropReport(root, replaced);
  }
  return written.map(({ slug: project, entry }) => ({ slug: project, id: entry.id }));
}

/** Each project's YOLO report as Reports lists it: the project's own work, unless the user deleted it. */
export function yoloReports(root, deleted) {
  return Object.entries(readIndex(root)).flatMap(([slug, { id, title, at }]) => {
    if (deleted.has(id)) return [];
    const body = readReport(root, id, null);
    return body === null ? [] : [{ id, title, scheduleId: `work.${slug}.yolo`, at, body, outcome: 'completed' }];
  });
}
