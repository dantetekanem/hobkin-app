import { taskPrompt } from '../ludicrous/prompts.mjs';
import { CRITERIA, scoresOf } from './classified.mjs';
import { isImprovementKey, RAISE_KEY } from './improvement-keys.mjs';
import { nameOf } from './names.mjs';
import { specName } from './proofs.mjs';
import { GRADED_BY } from './review-grades.mjs';
import { fileItem, oneLine, readItems, readModeFrozen, retryItem, updateItem } from './store.mjs';

/**
 * What raises a project's ratings (106-self-improvement). Change Review scores each finished change five ways, and writes what would raise a low
 * score. Two things come of that here. A change held only by what its own agent can put right goes back to that agent, with those lines. And the
 * project's next improvement is filed from what holds it down: tests that fail on its default branch, a model that breaks there, then the score
 * its changes miss most.
 *
 * Both go one at a time on a project, and neither waits for good on an item nobody is moving, since one such item once kept a project from ever
 * getting ready. A review's words are evidence: they say what to work on and decide no merge, which stays with the user's rules and Hobkin's own
 * checks. YOLO mode reads this module, so it imports nothing of YOLO mode's, and the caller says which projects, floors and checks to go by.
 */

/** How often one change goes back to be raised before it waits for the user. */
export const MOST_RAISES = 2;
/** How many raises are filed on one project in a day. */
export const MOST_RAISES_A_DAY = 3;
/** How many changes must miss a score's floor, rated since the last raise of that score was filed, before it is raised again. */
export const FRESH_MISSES = 3;
/** For how many days a finished raise that does not land holds back the project's other raises, from its rating. */
export const FINISHED_HOLDS_DAYS = 2;
/** For how many days a raise that got nowhere, held for no progress or with nothing found to do, holds back the next of its own kind. */
export const HELD_HOLDS_DAYS = 7;
/** How many runs in a row may fail on a change that went back before nobody tries it again by itself. */
export const MOST_FAILED_RUNS = 3;

const RATINGS_READ = 20;
const MOST_ASKS = 5;
const MOST_ITEMS = 8;
const SHORT_SHA = 7;
const WHOLE_PROJECT = 'project';
const WITH_AN_AGENT = ['open', 'doing'];
// As safety work counts it (`safety.mjs`), which reads YOLO mode, so its list is not imported here.
const UNFINISHED = ['open', 'doing', 'stuck', 'waiting', 'branch', 'pr'];
// A raise that landed, or found nothing to do, lets the next of its kind come.
const ENDED_WELL = ['merged', 'done'];
const FINISHED = ['branch', 'pr'];
const DAY_MS = 24 * 3600000;

const cutToOneDecimal = number => Math.floor(number * 10) / 10;
const dayOf = at => new Date(at).toISOString().slice(0, 10);
const isOver = (days, since, now) => now - Date.parse(since) > days * DAY_MS;

// Held for no progress: its runs got nowhere, and no other starts by itself.
const isHeld = ({ workCheckpoint }) => workCheckpoint?.held === true;

/** Which items of a project nobody is moving: held for no progress, or set aside in the queue. Someone has to look at one before it goes on. */
function standsStill(root, slug) {
  const { queueSkipped } = readModeFrozen(root);
  return item => isHeld(item) || queueSkipped.includes(`item:${slug}:${item.id}`);
}

/* What the ratings of a project say. */

/** The newest ratings Change Review gave on a project, newest first, each with its change and what Hobkin works out from it. */
function ratingsOn(items, floors) {
  return items
    .filter(({ review }) => review?.by === GRADED_BY && CRITERIA.every(name => review.scores?.[name]))
    .toSorted((left, right) => (right.review.at ?? '').localeCompare(left.review.at ?? ''))
    .slice(0, RATINGS_READ)
    .map(({ title, review }) => {
      const { scores, head, rate, floors: broken } = scoresOf(review, [], floors);
      return { title, at: review.at ?? '', scores, head, rate, broken: broken.map(({ criterion }) => criterion) };
    });
}

/**
 * What reviews wrote would raise one score, the most asked for first, then the newest. Two asks are one only in the same words, whatever their
 * case and the space around them. The same thing asked in other words cannot be told from another thing, so it counts apart, and `times` never
 * says more than was seen. A review counts once, and the words and the place are the newest one's.
 */
function asksIn(ratings, name) {
  const asks = new Map();
  for (const { title, head, scores } of ratings) {
    const seen = new Set();
    for (const { do: written, why, at } of scores[name].items ?? []) {
      const what = oneLine(written);
      const same = what.toLowerCase();
      if (seen.has(same)) continue;
      seen.add(same);
      const known = asks.get(same);
      if (known) known.times += 1;
      else asks.set(same, { do: what, why: oneLine(why), at: oneLine(at), times: 1, title, head });
    }
  }
  return [...asks.values()].toSorted((left, right) => right.times - left.times);
}

/**
 * What the newest ratings on a project say: how many changes were rated, how many met the user's rate and every floor, and each score that missed
 * its floor, the most missed first, with what the reviews of those changes asked for. Null when nothing there was rated.
 */
export function ratingsView(root, slug, { floors, lowestRate }) {
  const ratings = ratingsOn(readItems(root, slug), floors);
  if (!ratings.length) return null;

  const criteria = CRITERIA.flatMap(name => {
    const missed = ratings.filter(({ broken }) => broken.includes(name));
    if (!missed.length) return [];
    const average = cutToOneDecimal(ratings.reduce((sum, { scores }) => sum + scores[name].score, 0) / ratings.length);
    const asks = asksIn(missed, name).slice(0, MOST_ASKS).map(({ do: what, why, at, times }) => ({ do: what, why, at, times }));
    return [{ name, needs: floors[name], missed: missed.length, average, asks }];
  });
  return {
    rated: ratings.length,
    clear: ratings.filter(({ rate, broken }) => rate >= lowestRate && !broken.length).length,
    criteria: criteria.toSorted((left, right) => right.missed - left.missed),
  };
}

/**
 * How many changes of a project were rated after `since` with a visibility no review gave: nobody knew anything of its monitoring, so a rule put it
 * under the floor, and it does so on every change there.
 */
export const ratedBlind = (root, slug, { floors, since }) => ratingsOn(readItems(root, slug), floors)
  .filter(({ at, broken, scores }) => at > since && broken.includes('visibility') && scores.visibility.byRule).length;

/* A change that goes back to its own agent. */

/**
 * What a failed run of the project's suite found: the tests it names, five at most, and how many failed. A type check names no test, so its line
 * stands for it, without the commit, which is another one every time.
 */
function failedIn({ line = '', failing = [], failingCount = 0 }) {
  const names = failing.length ? failing : [line.replace(/ at [0-9a-f]{7,40}\b/, '')];
  return { names, count: Math.max(failingCount, names.length) };
}

/**
 * Whether the last time a change went back raised anything, which is what earns it another. A higher rate did. Where tests are what holds it now
 * the rate need not have moved, so what fails is compared: fewer fail than then, or one that failed then no longer does. And when none failed
 * then, everything it went back for is put right, since the suite runs only on a change nothing else holds. With no run of the suite to go by,
 * only the rate speaks. A change can also go back before anyone rated it, for what a run of Hobkin's own found wrong with it. Rated since, that was
 * put right, and still not rated, it was not. One whose last rating sent it back has nothing to compare until it is rated again, so what a run
 * found since is news to its agent.
 */
function raisedLastTime({ rate, failed }, scores, suite) {
  if (rate === null) return scores !== null;
  if (!scores || scores.rate > rate) return true;
  if (!suite) return false;
  if (!failed) return true;
  const now = failedIn(suite);
  return now.count < failed.count || failed.names.some(name => !now.names.includes(name));
}

/**
 * Whether a change may go back once more by its own record: twice at most, once at each commit, and not after a try that raised nothing. What Hobkin
 * makes of it now is its commit, `head`, its `scores`, null until a review of that commit gave them, and `suite`, the run of its project's tests that
 * failed on it, if one did. A yes here with a no from `askToRaise` means it waits its turn. With a no here it waits for the user.
 */
export function canGoBack({ raises = null }, { head, scores, suite = null }) {
  return !raises || (raises.count < MOST_RAISES && raises.head !== head && raisedLastTime(raises, scores, suite));
}

/** Whether another change of the project is back with its agent now. A project that just became ready can have dozens to raise, so they take turns. */
function anotherIsBack(root, slug, id) {
  const still = standsStill(root, slug);
  return readItems(root, slug).some(other => other.id !== id && other.raiseAsked && WITH_AN_AGENT.includes(other.state) && !still(other));
}

/**
 * What the review wrote would raise a change, for its agent: the scores under their floor first, then the others, the largest gain first. What
 * asks for the whole project comes last, since the agent of one change cannot put a project right.
 */
function itemsFor({ scores }, low) {
  const wide = ({ at }) => Number(at === WHOLE_PROJECT);
  const met = ({ criterion }) => Number(!low.includes(criterion));
  return CRITERIA
    .flatMap(criterion => (scores[criterion].items ?? []).map(item => ({ ...item, criterion })))
    .toSorted((left, right) => wide(left) - wide(right) || met(left) - met(right) || right.gain - left.gain)
    .slice(0, MOST_ITEMS)
    .map(({ criterion, at, do: what, why }) => ({ criterion, at, do: what, why }));
}

/**
 * Sends a finished change back to its own item and branch when every reason it waits is one its agent can take away, and answers whether it did.
 * `holds` are those reasons, and `found` what Hobkin makes of the change now, as `canGoBack` reads it. A no writes nothing: the change waits its
 * turn or for the user, as `canGoBack` says. `needs`, `scores` and `failing` say why it came back even where its review wrote nothing to do.
 * `limits` is what would still keep it from landing by itself (`limitsOf`): its size, which what it adds counts toward too, and a change to its
 * project's checks.
 */
export function askToRaise(root, { slug, item, holds, found, limits = null, now = Date.now() }) {
  const itsAgents = holds.length > 0 && holds.every(({ raise }) => raise === true);
  if (!itsAgents || !canGoBack(item, found) || anotherIsBack(root, slug, item.id)) return false;

  const { head, scores, suite } = found;
  const failed = suite && failedIn(suite);
  const rate = scores?.rate ?? null;
  const low = scores?.floors.map(({ criterion }) => criterion) ?? [];
  updateItem(root, slug, item.id, {
    raiseAsked: { rate, scores: low, needs: holds.map(({ why }) => why), items: scores ? itemsFor(item.review, low) : [], failing: failed?.names ?? [], limits },
    raises: { count: (item.raises?.count ?? 0) + 1, head, rate, ...(failed ? { failed } : {}) },
  }, now);
  retryItem(root, slug, item.id, now);
  return true;
}

// Whether an agent has a finished change again only because Hobkin sent it back, to raise it or for a model. The user asked nothing more of it.
const isSentBack = ({ raiseAsked, modelAsked, workNote, reviewAsked }) => Boolean(raiseAsked || modelAsked) && !workNote && !reviewAsked;

/**
 * Whether the runs of a change Hobkin sent back got nowhere: they were held for no progress, say they are blocked by something no survey can see
 * change, or failed three times in a row. One whose run asked the user something waits for that answer, and one that waits for a file of the default
 * branch goes on by itself once it changes. `checkpoint` is what the last run left, null for one that failed, and `attempts` counts it.
 */
export function gotNowhere(item, { checkpoint = null, attempts }) {
  if (!isSentBack(item)) return false;
  if (!checkpoint) return attempts >= MOST_FAILED_RUNS;
  const { held, record, blockedOn = null } = checkpoint;
  return held && (blockedOn ? !blockedOn.path : record !== 'waiting');
}

/**
 * Makes a change Hobkin sent back the finished change it was, once its runs got nowhere, so it is neither tried for ever nor lost from what waits to
 * merge. The try is spent: at the commit it went back with it is the user's now, and one its runs did change is rated again first.
 */
export const giveBack = (root, slug, { id, pr }, now = Date.now()) => updateItem(root, slug, id, {
  state: pr ? 'pr' : 'branch', raiseAsked: null, modelAsked: null, workCheckpoint: null, blockedOn: null, attempts: 0, lastError: null,
}, now);

// Whose a change that went back is now, by the `whoseTurn` of YOLO mode's pass.
const NOW_WITH = {
  user: ', and it still waits for you',
  agent: ', and it goes back once more when its turn comes',
  hobkin: ', and the next step is Hobkin\'s',
};

/** That Hobkin sent a change back to raise it, and whose `turn` it is now, in a sentence for a change that still waits. Null when it never did. */
export function raiseWords({ state, raiseAsked, raises }, turn = null) {
  if (!raises) return null;
  if (raiseAsked && WITH_AN_AGENT.includes(state)) return 'Hobkin sent it back to its agent to raise it.';
  return `Hobkin sent it back ${raises.count === 1 ? 'once' : 'twice'} to raise it${NOW_WITH[turn] ?? ''}.`;
}

/* The next improvement of a project. */

// The kinds of raise, each as what its keys start with.
const OF_SUITE = `${RAISE_KEY}suite:`;
const OF_MODELS = `${RAISE_KEY}model:`;
const ofModel = spec => `${OF_MODELS}${specName(spec)}:`;
const ofScore = name => `${RAISE_KEY}${name}:`;

// Each score as the question its review answers, the section of the brief that says what the work is, and the title its card shows.
const RAISING = {
  coverage: { question: 'whether tests cover the change', work: 'tests', title: name => `Cover more of ${name} with tests` },
  proof: { question: 'whether tests were added or changed to prove it works', work: 'tests', title: name => `Add the tests that prove ${name} works` },
  safety: { question: 'whether it risks the deploy or data', work: 'guard', title: name => `Make changes to ${name} safer to deploy` },
  visibility: { question: 'whether a regression would show in the monitoring, and how fast', work: 'monitoring', title: name => `Make a regression on ${name} show sooner` },
  rollback: { question: 'how fast it can be taken back', work: 'guard', title: name => `Make changes to ${name} faster to take back` },
};

const section = (name, values = {}) => taskPrompt('raise-brief', name, values);

/** The size the user's rules let land by itself, counted as those rules count it. A limit they turned off is left out, and with none it is empty. */
function sizeOf(limits) {
  const { mostLines = null, mostAreas = null } = limits ?? {};
  return [
    mostLines !== null && `at most ${mostLines} lines added or deleted, tests included`,
    mostAreas !== null && `at most ${mostAreas} ${mostAreas === 1 ? 'area' : 'areas'} of the code, an area being the first two folders of a path`,
  ].filter(Boolean).join(', and ');
}

/** A raise's whole brief: what holds the project down and how to raise it, then what would keep it from landing by itself and how it ends. */
function briefOf(said, limits) {
  const size = sizeOf(limits);
  const rules = [size && section('size', { size }), limits?.checksStay && section('checks')].filter(Boolean);
  return [...said, ...rules, section('ends')].join('\n\n').replace(/\n{3,}/g, '\n\n');
}

// A test's name or a review's words open their line in quotes, as somebody's words. Bare, a line such as `- A8 has no test` would be read as
// acceptance its run has to report on (`acceptanceCriteria`, controls.mjs).
const bullets = lines => lines.map(line => `- ${line}`).join('\n');

// The day is in every key. Nothing lands on a default branch that fails, so it can stand at one commit for longer than its raise was held.
function suiteRaise(project, { commit, line, failing = [] }, day) {
  const name = nameOf(project);
  const seenAt = `${OF_SUITE}${commit.slice(0, 12)}:`;
  const named = bullets(failing.map(test => `"${oneLine(test)}"`));
  return {
    of: OF_SUITE,
    seenAt,
    key: `${seenAt}${day}`,
    kind: 'fix',
    impact: 'high',
    title: failing.length ? `Fix the failing tests on ${name}` : `Make the checks of ${name} pass again`,
    said: [section('suite', { name, commit, line, failing: named })],
  };
}

function modelRaise(project, spec, day) {
  const name = nameOf(project);
  const of = ofModel(spec);
  return { of, key: `${of}${day}`, kind: 'fix', impact: 'high', title: `Make ${specName(spec)} hold again on ${name}`, said: [section('model', { name, spec })] };
}

const changeSaid = ({ title, head }) => `"${oneLine(title)}" (${head.slice(0, SHORT_SHA)})`;
const askLine = ({ do: what, why, at, times, ...change }) => [
  `"${what}"`, `Where: ${at === WHOLE_PROJECT ? 'the whole project' : `\`${at}\``} in ${changeSaid(change)}.`, `Why: "${why}"`, times > 1 && `The same in ${times} reviews.`,
].filter(Boolean).join(' ');

/** A raise of one score, from the reviews of the changes that missed it. Where none wrote what would raise it, its brief says what they saw. */
function scoreRaise(project, { name: score, needs, ratings, missed }, day) {
  const { question, work, title } = RAISING[score];
  const of = ofScore(score);
  const name = nameOf(project);
  const asks = asksIn(missed, score).slice(0, MOST_ITEMS).map(askLine);
  const saw = missed.slice(0, MOST_ITEMS).map(({ scores, ...change }) => `${changeSaid(change)} scored ${scores[score].score}: ${oneLine(scores[score].evidence)}`);
  const wrote = asks.length ? 'This is what their reviews wrote would raise it, the most asked for first:' : 'Their reviews wrote nothing to do for it, so this is what they saw:';
  const found = section('score', { name, score, question, needs, wrote, rated: ratings.length, missed: missed.length, asks: bullets(asks.length ? asks : saw) });
  return { of, key: `${of}${day}`, kind: 'improvement', impact: 'medium', title: title(name), said: [found, section(work)] };
}

/**
 * The scores with enough fresh misses to raise, the most missed first. What was rated before the last raise of a score was filed is spent. A
 * score a rule gave, where nothing of the project's monitoring is known, is no review's finding, and its readiness work is what raises it.
 */
function scoresToRaise(items, floors) {
  const ratings = ratingsOn(items, floors);
  return CRITERIA.map(name => {
    const last = items.filter(({ key }) => key?.startsWith(ofScore(name))).map(({ at }) => at).toSorted().at(-1);
    const fresh = ratings.filter(({ at }) => !last || at > last);
    return { name, needs: floors[name], ratings: fresh, missed: fresh.filter(({ broken, scores }) => broken.includes(name) && !scores[name].byRule) };
  }).filter(({ missed }) => missed.length >= FRESH_MISSES).toSorted((left, right) => right.missed.length - left.missed.length);
}

/** What would raise a project now, in the order it is filed: its failing tests, each model that breaks, then its scores. */
const raisesFor = ({ project, bar, brokenModels = [], floors }, items, day) => [
  ...(bar?.outcome === 'failed' ? [suiteRaise(project, bar, day)] : []),
  ...brokenModels.map(spec => modelRaise(project, spec, day)),
  ...scoresToRaise(items, floors).map(score => scoreRaise(project, score, day)),
];

/**
 * Which raises of a project are under way, so the others wait for them. One is until it lands, stands still or is left to the user, and a
 * finished one for two days at most, whatever keeps it from landing. The days count from its rating, so what Hobkin writes on it later starts
 * no new count, and from when it was last written where nobody rated it.
 */
function underWayOn(root, slug, { left, now }) {
  const still = standsStill(root, slug);
  const waitedLong = ({ state, review, updatedAt, at }) => FINISHED.includes(state) && isOver(FINISHED_HOLDS_DAYS, review?.at ?? updatedAt ?? at, now);
  return item => UNFINISHED.includes(item.state) && !still(item) && !left.has(`${slug}:${item.id}`) && !waitedLong(item);
}

/**
 * Which raises hold back the next of their own kind: every one that did not end well, wherever it stands. The user's no does so for good, and one
 * they set aside in the queue does until they bring it back. One held for no progress does for a week, and then the next may try, while its cause
 * still stands. So does one whose run found nothing to do and landed nothing, since the next would find the same tomorrow, unless the tests it was
 * for passed meanwhile and fail again `since`.
 */
function holdsItsKind({ since = null, now }) {
  const givenUp = item => UNFINISHED.includes(item.state) && isHeld(item) && isOver(HELD_HOLDS_DAYS, item.updatedAt, now);
  const cameBack = item => item.key.startsWith(OF_SUITE) && since !== null && since > item.updatedAt;
  // A start gives an item its branch, so one that ended with none ended before any run.
  const foundNothing = item => item.state === 'done' && Boolean(item.branch) && !item.landedParts?.length
    && !isOver(HELD_HOLDS_DAYS, item.updatedAt, now) && !cameBack(item);
  return item => foundNothing(item) || (!ENDED_WELL.includes(item.state) && !givenUp(item));
}

/**
 * The first raise a project may have now, or null. It waits while another is under way, while the last of its own kind holds it, and once three
 * were filed that day. Only the raise for failing tests waits for no other kind: nothing lands on a default branch that fails, so a finished
 * raise waiting for those very tests would hold back the one work that can free it.
 */
function nextRaise(root, asked, { left, now }) {
  const { slug } = asked.project;
  const items = readItems(root, slug);
  const raises = items.filter(({ key }) => key?.startsWith(RAISE_KEY));
  const day = dayOf(now);
  if (raises.filter(({ at }) => dayOf(at) === day).length >= MOST_RAISES_A_DAY) return null;

  const busy = raises.some(underWayOn(root, slug, { left, now }));
  const holding = raises.filter(holdsItsKind({ since: asked.bar?.since, now })).map(({ key }) => key);
  const filed = new Set(raises.map(({ key }) => key));
  // One that landed moved the default branch on, so what was seen failing at the commit before it is out of date.
  const landed = raises.filter(({ state }) => state === 'merged').map(({ key }) => key);
  const isOld = seenAt => Boolean(seenAt) && landed.some(theirs => theirs.startsWith(seenAt));
  const mayCome = ({ of, key, seenAt }) => (!busy || of === OF_SUITE) && !filed.has(key) && !isOld(seenAt) && !holding.some(theirs => theirs.startsWith(of));
  return raisesFor(asked, items, day).find(mayCome) ?? null;
}

/** Why a raise has nothing left to do, or null while it has: the tests pass again, or the model it is for is not among those that break. */
function whyOver(key, { bar, brokenModels }) {
  if (key.startsWith(OF_SUITE)) return bar?.outcome === 'passed' ? `Nothing is left to fix: ${bar.line}` : null;
  if (!key.startsWith(OF_MODELS) || !brokenModels || brokenModels.some(spec => key.startsWith(ofModel(spec)))) return null;
  return `${key.slice(OF_MODELS.length).split(':')[0]} no longer holds the project back.`;
}

/**
 * Ends each raise that no run has begun and that has nothing left to do, so no run is spent on finding that out. A start gives an item its branch,
 * so one with a branch has begun, and its run says how it ended. One held or set aside is for whoever looks at it.
 */
function endWhatIsOver(root, asked, now) {
  const { slug } = asked.project;
  const still = standsStill(root, slug);
  const waiting = readItems(root, slug).filter(item => item.key?.startsWith(RAISE_KEY) && item.state === 'open' && !item.branch && !still(item));
  for (const { id, key } of waiting) {
    const reason = whyOver(key, asked);
    if (reason) updateItem(root, slug, id, { state: 'done', reason }, now);
  }
}

/**
 * Files the next improvement of each project given, and answers what it filed. The caller gives only projects YOLO mode is on for and that are
 * running, with what Hobkin found on each one's default branch: `bar`, its own run of the tests, and `brokenModels`, the specs that break there.
 * `limits` is what the user's rules let land by itself there, and `left` holds the improvement work that is rated and waits for the user, as
 * `<project>:<item>`.
 */
export function fileRaises(root, { now = Date.now(), projects, left = new Set() }) {
  return projects.flatMap(asked => {
    endWhatIsOver(root, asked, now);
    const raise = nextRaise(root, asked, { left, now });
    if (!raise) return [];
    const { of, seenAt, said, ...item } = raise;
    const { id, title } = fileItem(root, asked.project.slug, { ...item, brief: briefOf(said, asked.limits) }, now);
    return [{ slug: asked.project.slug, name: nameOf(asked.project), id, title }];
  });
}

/** The improvement work of a project that has not ended: its readiness, a part of it, an area of its safety net, or a raise. */
export const improvingOn = (root, slug) => readItems(root, slug)
  .filter(({ key, state }) => isImprovementKey(key) && UNFINISHED.includes(state))
  .map(({ id, title, state, key }) => ({ item: id, title, state, key }));
