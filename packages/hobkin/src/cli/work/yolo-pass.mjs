import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { postClientNotice } from '../client-notices.mjs';
import { readVersioned } from '../file-version.mjs';
import { readBar } from './bar.mjs';
import { CRITERIA, scoresOf } from './classified.mjs';
import { whyWorkModeWaits } from './controls.mjs';
import { AFTER_DEPLOY_MINUTES, deployHeld, READINGS, readingFrom, sawIn } from './deploys.mjs';
import { userTrouble } from './launches.mjs';
import { readMachines, unmodeledIn } from './machines.mjs';
import { readOnce } from './one-read.mjs';
import { askRecheck } from './proof-checks.mjs';
import { proofWaitOf } from './proof-lane.mjs';
import { GRADED_BY, gradesMatch } from './review-grades.mjs';
import { nameOf } from './names.mjs';
import { changeHoldsWith } from './patterns.mjs';
import { changeModels, specName } from './proofs.mjs';
import { askToRaise, canGoBack, MOST_RAISES } from './raise.mjs';
import { heldByItsGrade, landingList, ratingWords, weighedRows } from './reads.mjs';
import { paths, readMode, readItems, readProject, retryItem, updateItem } from './store.mjs';
import { checkSuites } from './suite.mjs';
import { readUnmerged } from './unmerged.mjs';
import { fullHead, readVerification } from './verification/evidence.mjs';
import { holdProject, isImprovementWork, prepareProjects, readinessOf, readYolo, settleSwitches, yoloOnProject } from './yolo.mjs';
import { fixesTheSuite, landChecked, suiteHold } from './yolo-land.mjs';
import { MONITORING } from './yolo-parts.mjs';
import { FLOOR_RULES, floorsOf, HIGHEST_RATE, projectRulesOf, RULE_DEFAULTS, rulesOf } from './yolo-rules.mjs';
import { defaultPullGh, mergeOwnPull, noHostedCiWithLocalTests, pullCandidates, PULLS_OFF, pullSurveyHolds, signedInUser } from './yolo-pulls.mjs';

/**
 * The one place a change merges with no yes from the user. It runs after the director's own survey and returns at once while YOLO mode is off.
 * A change goes only on a project that is ready and that YOLO mode is on for, as a finished local branch or its own open pull request the
 * landing list would let go, scored by its review for the exact pending comparison the survey read, of a small kind, with no floor broken and at
 * or above the user's rate. Work Hobkin filed to make its project better goes on one that is not ready yet, since it is what makes it ready
 * (106-self-improvement). A local branch lands as the very commit Hobkin's own run of its project's tests passed on (`yolo-land.mjs`), and a pull
 * request on the code host, pinned to the commit the survey read, once the host says it may (`yolo-pulls.mjs`). One that waits only for what its
 * own agent can put right goes back to it (`raise.mjs`). Every merge is written down and said in Chat. Code never deploys: a deploy is handed to
 * the main agent.
 */

const SHORT_SHA = 7;
// A finished change waits to merge as a local branch or as its own open pull request.
const WAITS_TO_MERGE = ['branch', 'pr'];
export { AFTER_DEPLOY_MINUTES, READINGS };
export const kindWords = {
  performance: 'performance work',
  'bug-fix': 'a bug fix',
  'state-machine': 'a state machine fix',
  'package-update': 'a package update',
  'small-change': 'a small change',
  feature: 'a feature',
  unclear: 'a change its review could not place',
};
export const deployWords = {
  'handed on': 'Its deploy is with the main agent.',
  'not handed on': 'Nothing was deployed.',
  'nothing deploys': 'Nothing deploys on this project.',
  'no deploy path': 'Nothing was deployed: its deploy path is not set up yet.',
};

const ledgerPath = root => join(root, 'work', 'yolo.jsonl');
// A change to code a model covers merges by itself only when that model holds at the change's head.
const modelWords = {
  broken: ({ spec, why }) => `its model ${specName(spec)} breaks at this commit${why ? `: ${why}` : ''}`,
  unproven: ({ spec, why }) => `its model ${specName(spec)} did not hold at this commit${why ? `: ${why}` : ''}`,
  unchecked: ({ spec }) => `its model ${specName(spec)} has not been checked at this commit yet`,
};

// A model the change breaks is its agent's to put right, one nobody ran yet is Hobkin's to run, and one that did not end is the user's to look at.
const modelIsFor = { broken: 'raise', unchecked: 'hobkin' };

const ledgerCache = new Map();

function readJsonLines(file) {
  return readVersioned(ledgerCache, file, () => {
    if (!existsSync(file)) return [];
    return readFileSync(file, 'utf8').split('\n').filter(Boolean).flatMap(line => {
      try {
        return [JSON.parse(line)];
      } catch {
        // A line cut short by a crash costs that line and nothing else.
        return [];
      }
    });
  }, 64);
}

/**
 * One reason a change waits, with the setting that lets go of it, if any. Unless it says otherwise the reason is the user's to decide. `raise` is
 * one the change's own agent can take away, so the change goes back to it (`raise.mjs`). `model` goes back for its model first (`askForModel`),
 * and `hobkin` ends with Hobkin's own next look or work, with nothing for anyone to do.
 */
const asks = (why, setting = null, whose = null) => ({ why, setting, ...(whose ? { [whose]: true } : {}) });

const brokenVerb = specs => (specs.length > 1 ? 'break' : 'breaks');

// A project held by a broken model says which, as the models part names it, so the user sees what to fix or which switch to move.
function notReady({ holds = [], brokenModels = [] }) {
  const named = brokenModels.map(specName).join(', ');
  return holds.includes('noModelBreaks') && named ? `its project is not ready for YOLO mode: ${named} ${brokenVerb(brokenModels)} on the default branch` : 'its project is not ready for YOLO mode';
}

// With a change that makes a broken model hold allowed to merge, the change must cover every spec broken on the default branch and hold at its head.
function brokenNotFixed({ brokenModels = [] }, models) {
  const unfixed = brokenModels.filter(spec => models.find(model => model.spec === spec)?.state !== 'holds');
  if (!unfixed.length) return null;
  return `${unfixed.map(specName).join(', ')} ${brokenVerb(unfixed)} on the default branch, and this change does not make ${unfixed.length > 1 ? 'them' : 'it'} hold`;
}
const LEFT_NOTE = /^it still has work left/;

// What the landing list checks after a run's note, which a user who lets that note go still wants held. Earlier branches stay held (`row.holds`).
function otherLeftOut(row) {
  if (heldByItsGrade(row)) return ratingWords(row);
  if (!row.head) return 'the last survey did not read its branch, and hobkin work sync reads it';
  if (row.proved === false) return 'it has no proof';
  return row.holds ? 'it brings earlier branches with it' : null;
}

// What Hobkin does something about by itself: a survey reads the branch again, files a rebase for one that conflicts, and lands the layer under it,
// and a branch an agent is on is not finished yet.
const HOBKINS_GAPS = ['closing', 'rebase', 'stacked'];
const whoseLanding = row => (HOBKINS_GAPS.includes(row.gap) || !row.head ? 'hobkin' : null);

// The landing list's own reason for leaving a change out, unless it is a run's note the user let go and nothing else holds it.
function landingHold({ landable, leftOut, row, rules }) {
  if (landable) return null;
  const note = LEFT_NOTE.test(String(leftOut));
  if (note && rules.leftNoteMayMerge) {
    const other = otherLeftOut(row);
    return other ? asks(other, null, whoseLanding(row)) : null;
  }
  return asks(leftOut ?? 'the last survey did not list it to land, and hobkin work sync reads it again', note ? 'leftNoteMayMerge' : null, whoseLanding(row));
}

/**
 * Every known reason a finished change cannot merge automatically, in the pass's existing priority order, with its setting (if any).
 * The pass stops at the first reason; reporting can read the rest. `rules` are YOLO mode's settings for the project (`yolo-rules.mjs`), and with none the usual ones,
 * with the rate of `yolo`. `models` is what Hobkin's own runs say of each TLA+ model covering the change, at its head (`changeModels`), and
 * `unmodeled` the machines the state machines look found that it touches with no model naming those files (`unmodeledIn`). `leftOut` is why the landing list leaves it out, in that list's words, when it does.
 * `proof` is the verified proof lane's word on a change that is proof work: that lane lands it on Hobkin's own checks, so no rating is asked
 * of it here and none lets it through. `ownReadiness` marks the project's own improvement work, which is what makes a project ready, so a
 * project that is not ready yet does not hold it, and neither does its having been filed as a feature: its rating and every other rule do.
 * `tested` is what Hobkin's own run of the project's suite on the commit that would land found wrong (`suiteHold`), and `monitored` says
 * whether anything of the project's monitoring was recorded, which a visibility no monitoring was known for has to be rated again with.
 */
function waivesRequirements(decision, rawScope, states) {
  const failing = (decision.requirements ?? []).filter(req => req.mandatory && states.includes(req.state));
  return failing.length > 0 && failing.every(req => req.id === rawScope);
}

function exceptionWaives(decision, kind, { head, base, now }) {
  const { exception } = decision ?? {};
  if (!exception || !(Date.parse(exception.expiresAt) > now)) return false;
  const rawScope = String(exception.scope ?? '').trim();
  const scope = rawScope.toLowerCase();
  if (!rawScope) return false;
  if (scope === 'all' || rawScope === head || (base && head && rawScope === `${base}..${head}`)) return true;
  if (kind === 'missing') return ['proof', 'missing', 'missing-proof'].includes(scope) || waivesRequirements(decision, rawScope, ['missing', 'unknown']);
  if (kind === 'contradicted') return ['contradicted', 'contradicted-proof'].includes(scope);
  if (kind === 'risky') return ['risk', 'risky'].includes(scope);
  if (kind === 'held') {
    const onlyMissing = decision.proof === 'missing' && decision.risk !== 'risky';
    const onlyRisky = decision.risk === 'risky' && decision.proof !== 'missing' && decision.proof !== 'contradicted';
    if (onlyMissing && (['proof', 'missing', 'missing-proof'].includes(scope) || waivesRequirements(decision, rawScope, ['missing', 'unknown']))) return true;
    if (onlyRisky && ['risk', 'risky'].includes(scope)) return true;
    if (decision.risk !== 'risky' && decision.proof !== 'contradicted' && waivesRequirements(decision, rawScope, ['missing', 'unknown'])) return true;
    return false;
  }
  return false;
}

/**
 * Policy holds carried by the review's proof decision or `missing` note: a high numeric score never overrides missing proof,
 * contradicted proof, risky classification, or a held decision unless an unexpired matching exception waives it.
 */
function* decisionHolds(scores, { unit, base, now }) {
  const { decision, missing } = scores;
  let yielded = false;
  let waivedMissing = false;
  if (decision) {
    if (decision.candidate?.head && unit?.sha && decision.candidate.head !== unit.sha) {
      yield asks('its review decision is for another commit');
      return;
    }
    if (decision.candidate?.base && base && decision.candidate.base !== base) {
      yield asks('its review decision is for another pending comparison');
      return;
    }
    const ctx = { head: decision.candidate?.head ?? unit?.sha ?? scores.head, base: decision.candidate?.base ?? base, now };
    const contradictedBlocked = decision.proof === 'contradicted' && !exceptionWaives(decision, 'contradicted', ctx);
    const missingBlocked = decision.proof === 'missing' && !exceptionWaives(decision, 'missing', ctx);
    const riskyBlocked = decision.risk === 'risky' && !exceptionWaives(decision, 'risky', ctx);
    const heldBlocked = decision.eligibility === 'held' && !exceptionWaives(decision, 'held', ctx);
    waivedMissing = decision.proof === 'missing' && !missingBlocked;

    if (contradictedBlocked || missingBlocked || riskyBlocked || heldBlocked) {
      yielded = true;
      // Its agent can add a proof that is missing and fix what a test contradicts, which is what makes such a change risky. A change that is risky
      // for what it touches, and one whose tests the review could not run, are not its agent's to settle.
      const whose = contradictedBlocked || (missingBlocked && decision.risk === 'safe') ? 'raise' : null;
      const reasons = Array.isArray(decision.blockingReasons) ? decision.blockingReasons.filter(reason => typeof reason === 'string' && reason.trim()) : [];
      if (reasons.length) {
        for (const reason of reasons) yield asks(reason.trim(), null, whose);
      } else if (contradictedBlocked) {
        yield asks('its review found proof contradicted at this commit', null, whose);
      } else if (missingBlocked) {
        yield asks(missing ? `its review says proof is still missing: ${missing}` : 'its review says proof is still missing', null, whose);
      } else if (riskyBlocked) {
        yield asks('its review found this change risky');
      } else {
        yield asks('its review holds this change from automatic merge');
      }
    }
  }
  if (!yielded && !waivedMissing && typeof missing === 'string' && missing.trim()) {
    yield asks(`its review says proof is still missing: ${missing.trim()}`, null, 'raise');
  }
}

/** Confirmed property violations bound to this exact full commit SHA. Never holds pending, running, stalled, interrupted, unavailable, passed, or other revisions. */
function violatedProperties(properties, head) {
  if (!fullHead(head)) return [];
  let rows;
  if (Array.isArray(properties)) rows = properties;
  else if (properties && typeof properties === 'object' && properties.head === head && Array.isArray(properties.rows)) rows = properties.rows;
  else return [];
  const seen = new Set();
  const violated = [];
  for (const row of rows) {
    const id = typeof row?.id === 'string' ? row.id.trim() : '';
    if (!id || row?.state !== 'violated' || seen.has(id)) continue;
    seen.add(id);
    violated.push({ id });
  }
  return violated;
}

export function* holdsOf({ yolo, on, project, readiness, landable, leftOut = null, row, item, unit = {}, models = [], unmodeled = [], properties = [], proof = null, ownReadiness = false, tested = null, monitored = false, allowNoHostedCi = false, rules = { ...RULE_DEFAULTS, lowestRate: yolo.rate }, now = Date.now() }) {
  if (proof) {
    yield asks(`it is proof work, which lands once Hobkin's own checks pass: ${proof.why}`, null, proof.whose);
    return;
  }
  if (!yolo.on) yield asks('YOLO mode is off');
  // `on` is the project's own switch.
  if (on === false) yield asks('YOLO mode is off on its project');
  if (project?.paused) yield asks('its project is paused');
  if (!readiness.ready && !ownReadiness) yield asks(notReady(readiness), readiness.holds?.[0] ?? null);
  const unfixed = rules.brokenModelFixMayMerge ? brokenNotFixed(readiness, models) : null;
  if (unfixed) yield asks(unfixed, 'brokenModelFixMayMerge');
  const left = landingHold({ landable, leftOut, row, rules });
  if (left) yield left;
  if (!WAITS_TO_MERGE.includes(item.state)) {
    yield asks(`its item is ${item.state}, not finished work waiting to merge`);
    return;
  }
  if (item.state === 'pr' && !rules.mergePulls) yield asks(PULLS_OFF, 'mergePulls');
  if (row.holds && !rules.earlierBranchesMayMerge) yield asks('it brings earlier branches with it', 'earlierBranchesMayMerge');
  // The grades YOLO mode reads are Change Review's alone (`review-grades.mjs`): Hobkin's own scored run, or a record written any other way, is not read.
  const scores = item.review?.by === GRADED_BY ? scoresOf(item.review, models, floorsOf(rules)) : null;
  const current = gradesMatch(item.review, unit, row.stack);
  if (!scores) yield { ...asks('its review has not rated it'), needsReview: true };
  else if (!current) {
    // Nothing takes a review's commits to a pull request, so a review that changed the change leaves its scores on a commit the pull request lacks.
    let why = 'its scores are for an older commit';
    if (scores.head === unit.sha) {
      why = unit.headHere === false ? pullSurveyHolds(item, unit, { allowNoHostedCi }).next().value : 'its review did not verify this pending comparison';
    } else if (item.state === 'pr' && unit.sha) {
      why = `its review scored ${String(scores.head).slice(0, SHORT_SHA)}, and its pull request is at ${unit.sha.slice(0, SHORT_SHA)}`;
    }
    yield { ...asks(why), needsReview: true };
  } else if (!rules.kinds.includes(scores.kind)) yield asks(`its review calls it ${scores.kind}`, 'kinds');
  const ruled = scores?.scores.visibility;
  if (current && monitored && ruled.byRule && ruled.score < HIGHEST_RATE) {
    // Whatever else holds it, only its reviewer can score this again, and it goes back to its agent for the rest only once that is done.
    yield { ...asks('its visibility was scored before anything was known of its project\'s monitoring'), needsReview: true, again: true };
  }
  // Readiness work is filed as a feature only so it shows as one. What it is, is its review's to say, like any change.
  if (item.kind === 'feature' && !rules.kinds.includes('feature') && !ownReadiness) yield asks('its item is a feature', 'kinds');
  // A broken model is a floor, said before the proof score of 3 it leaves.
  for (const model of [...models.filter(({ state }) => state === 'broken'), ...models.filter(({ state }) => !['broken', 'holds'].includes(state))]) yield asks(modelWords[model.state](model), null, modelIsFor[model.state]);
  for (const machine of unmodeled) yield asks(`it changes ${machine.name}, a state machine no model covers yet`, null, 'model');
  for (const property of violatedProperties(properties, unit?.sha)) yield asks(`its property ${property.id} is violated at this commit`, null, 'raise');
  if (current) {
    yield* decisionHolds(scores, { unit, base: item.review?.base ?? null, now });
    // A visibility a rule set, with no monitoring known, is raised by the project's readiness work and by nothing in this change.
    const whoseFloor = criterion => (scores.scores[criterion].byRule ? 'hobkin' : 'raise');
    for (const { criterion, score, needs } of scores.floors) yield asks(`${criterion} scored ${score}, under ${needs}`, FLOOR_RULES[criterion], whoseFloor(criterion));
    if (scores.rate < rules.lowestRate) yield asks(`its general rate is ${scores.rate}, under ${rules.lowestRate}`, 'lowestRate', 'raise');
  }
  // What the survey read of a pull request comes first, since the change rules can only read a head this repository holds.
  if (item.state === 'pr') for (const reason of pullSurveyHolds(item, unit, { allowNoHostedCi })) yield asks(reason);
  yield* changeHoldsWith(item, unit, rules);
  // Said last: the suite runs only on a change nothing else holds.
  if (tested) yield { setting: null, ...tested };
}

export const holdOf = asked => holdsOf(asked).next().value ?? null;

/** `holdOf`'s reason alone, or null when the change may merge by itself. */
export const whyItAsks = asked => holdOf(asked)?.why ?? null;

// Where a merge by itself left the default branch, for the deploy job: here, or on the code host for a pull request.
const mergedWords = (target, pr) => (pr
  ? `YOLO mode merged its pull request ${pr} by itself on the code host, so the default branch there is at ${target}. Fetch it first.`
  : `YOLO mode merged this change into the default branch at ${target} by itself, and nothing was pushed.`);

/** The deploy of one merge, for the main agent to hand to one session, as it hands on work a card could not start. */
const deployJob = ({ project, item, target, pr, path, back }) => ({
  project: nameOf(project),
  item: item.id,
  title: item.title,
  branch: item.branch,
  commit: target,
  asked: `${mergedWords(target, pr)} `
    + `Deploy exactly that commit by the project's recorded path: ${path} Its way back: ${back} `
    + 'Prove it with the live revision and a real health check, report what deployed, and deploy nothing else. '
    + `Then watch its monitoring for ${AFTER_DEPLOY_MINUTES} minutes and record what it showed: pipe `
    + '{ "live": "the live revision and what showed the change working", "minutes": 30, "errors": { "regressed": false, "saw": "one line" }, '
    + '"slowQueries": { "regressed": false, "saw": "one line" }, "latency": { "regressed": false, "saw": "the figure against its baseline" } } '
    + `to hobkin work yolo ${project.slug} ${item.id}. A regression is recorded the moment it shows, without waiting for the window to end. `
    + 'Look at the monitoring now and record what it shows. Never wait for a later look: no sleep in the shell, no polling, no waiting tool. '
    + 'A reading the project has no monitoring for is { "notApplicable": "the reason" }, and with none at all it is recorded at once. '
    + 'The issue the change came from closes once that reading says the deploy held.',
  why: 'YOLO mode is on and this project is ready for it',
});

/** Every line of the ledger, oldest first: each merge by itself, with `target`, and each reading of the monitoring after its deploy, with `after`. */
export const readLedger = root => readJsonLines(ledgerPath(root));

const mergedByYolo = (root, slug, id) => readLedger(root).some(line => line.slug === slug && line.item === id && line.target);

/**
 * What the monitoring showed after a change YOLO mode merged was deployed: errors, slow queries, and latency against its baseline, over the
 * window. It is written down and said in Chat. A regression is a problem at once: it is told as critical, recorded as trouble on that change
 * so its fix is filed, and the project stops merging by itself until its readiness is checked again. A calm reading has to cover the window,
 * unless the project has no monitoring at all. Its deploy then held, or not, and the pass after merges closes its issue once it held.
 */
export function recordAfterDeploy(root, project, item, sent, now = Date.now()) {
  const { slug } = project;
  if (!mergedByYolo(root, slug, item.id)) throw Error(`YOLO mode did not merge "${item.title}", so it has no deploy of its own to report on.`);
  const reading = readingFrom(sent);
  const { after, regressed, unmonitored } = reading;

  appendFileSync(ledgerPath(root), `${JSON.stringify({ at: new Date(now).toISOString(), slug, item: item.id, title: item.title, after, regressed })}\n`, { mode: 0o600 });
  if (item.deploy) deployHeld(root, slug, item, reading, now);
  const named = `"${item.title}" on ${nameOf(project)}`;
  const saw = names => sawIn(after, names);
  if (!regressed.length) {
    const line = unmonitored
      ? `After its deploy, ${named} is live, with no monitoring to watch.${after.live ? ` ${after.live}` : ''}`
      : `After its deploy, ${named} held for ${after.minutes} minutes: ${saw(READINGS)}`;
    postClientNotice(root, { key: `yolo-after:${slug}:${item.id}`, line, tone: 'useful' }, now);
    return { regressed, line };
  }

  userTrouble(root, slug, item, { why: `After YOLO mode deployed it: ${saw(regressed)}` }, now);
  holdProject(root, slug, { item: item.id, title: item.title }, now);
  const line = `Problem after YOLO mode deployed ${named}: ${saw(regressed)} Its fix is filed, and ${nameOf(project)} asks you again until its readiness is checked.`;
  postClientNotice(root, { key: `yolo-problem:${slug}:${item.id}`, line, tone: 'critical' }, now);
  return { regressed, line };
}

// A deploy path is an improvement, so a project can be ready without one, and then nothing is deployed.
export function deployOf({ parts: { deploy } }, handOff) {
  if (deploy.state !== 'done') return 'no deploy path';
  if (deploy.deploys === false) return 'nothing deploys';
  return handOff ? 'handed on' : 'not handed on';
}

/**
 * `pr` is the pull request it merged through on the code host, and null for a local merge. `relied` says the checks its branch requires could
 * not be listed, so the merge stood on the host's own clean state alone.
 */
function report(root, { project, item, head, target, pr = null, relied = null, readiness, handOff, now }) {
  const { kind, rate, scores } = scoresOf(item.review);
  const deploy = deployOf(readiness, handOff);
  const merged = {
    at: new Date(now).toISOString(),
    slug: project.slug,
    item: item.id,
    title: item.title,
    head,
    target,
    ...(pr ? { pr } : {}),
    ...(relied ? { checks: 'not listed' } : {}),
    kind,
    rate,
    scores: Object.fromEntries(CRITERIA.map(criterion => [criterion, scores[criterion].score])),
    deploy,
  };
  mkdirSync(join(root, 'work'), { recursive: true, mode: 0o700 });
  appendFileSync(ledgerPath(root), `${JSON.stringify(merged)}\n`, { mode: 0o600 });

  const how = pr ? `by itself, through its pull request ${pr} on the code host` : 'by itself';
  const checks = relied ? ` ${relied}.` : '';
  const line = `YOLO mode merged "${item.title}" on ${nameOf(project)} ${how}: ${kindWords[kind]} rated ${rate}, at ${head.slice(0, SHORT_SHA)}. ${deployWords[deploy]}${checks}`;
  postClientNotice(root, { key: `yolo:${project.slug}:${item.id}`, line, tone: 'useful' }, now);
  if (deploy === 'handed on') {
    // Its deploy is this mode's own, so the pass after merges asks nothing about it, and its issue waits for that deploy's reading.
    updateItem(root, project.slug, item.id, { deploy: { state: 'deploying', by: 'yolo', commit: target, at: merged.at, handedAt: merged.at } }, now);
    handOff(deployJob({ project, item, target, pr, path: readiness.parts.deploy.line, back: readiness.parts.rollback.line }));
  }
  return merged;
}

// Asked once for each review, and no more often than a change goes back to be raised, since a run that commits something else is rated anew.
const mayAskForModel = ({ modelAskedFor, modelAsks = 0, review }) => modelAsks < MOST_RAISES && modelAskedFor !== review?.head;

/**
 * A change heading to a merge by itself that waits only for the model of a machine it touches goes back to its own item and branch for that
 * model. Its run commits the model and nothing else, and Hobkin checks the model at the new head itself, with any model nobody ran yet. Like a
 * review, it goes ahead of new work.
 */
function askForModel(root, { asked, models, now }) {
  const { row, item, unmodeled } = asked;
  const checked = models.filter(({ state }) => state !== 'unchecked');
  if (!unmodeled.length || whyItAsks({ ...asked, models: checked, unmodeled: [] })) return;
  if (!mayAskForModel(item)) return;

  updateItem(root, row.slug, item.id, { modelAsked: { machines: unmodeled }, modelAskedFor: item.review.head, modelAsks: (item.modelAsks ?? 0) + 1 }, now);
  retryItem(root, row.slug, item.id, now);
}

/** What keeps a change waiting for the user however it is rated, which the agent that builds it is told: its size, and what it does to the checks. */
export const limitsOf = ({ mostLines, mostAreas, deletedTestsMayMerge }) => ({ mostLines, mostAreas, checksStay: !deletedTestsMayMerge });

/** What Hobkin makes of a finished change now, which says whether it may go back once more (`canGoBack`). A review of another commit rates nothing here. */
const foundOf = ({ item, unit, row, rules, tested }, models) => ({
  head: unit.sha,
  scores: gradesMatch(item.review, unit, row.stack) ? scoresOf(item.review, models, floorsOf(rules)) : null,
  suite: tested?.raise ? item.yoloCheck : null,
});

/**
 * Whose a finished change is now, by everything that holds it: `hobkin`, which looks at it, checks, rates or rebases it next, its own `agent`, which
 * it goes back to, the `user`, who decides, or null when nothing holds it, so it merges on the next pass. What Hobkin ends by itself comes first,
 * since it may be all there is. Then what is the user's, rated or not, since no rating is spent on a change that waits for them anyway, and none on
 * one already known to be wrong: that goes back to its agent before anyone rates it.
 */
export function whoseTurn({ asked, models, holds = [...holdsOf({ ...asked, models })] }) {
  if (!holds.length) return null;
  if (holds.some(({ hobkin, again }) => hobkin || again)) return 'hobkin';
  if (holds.some(({ raise, model, needsReview }) => !raise && !model && !needsReview)) return 'user';
  if (holds.some(({ raise }) => raise)) return canGoBack(asked.item, foundOf(asked, models)) ? 'agent' : 'user';
  if (holds.some(({ needsReview }) => needsReview)) return 'hobkin';
  return mayAskForModel(asked.item) ? 'agent' : 'user';
}

/**
 * Whether a change on a YOLO-on project belongs to YOLO's background pipeline (`yolo`, `hobkin`, `agent`) or should be
 * escalated to the user's Change Review inbox (`user`). Permanent user-policy holds (size, areas, sensitive paths,
 * features, deleted tests, or exhausted retries) escalate to `user` unless active Hobkin/agent/rebase/proof work is in
 * flight. Projects with YOLO off or paused always return `user`.
 */
const IN_FLIGHT_HOBKIN = /^(an agent is still working on it|it conflicts with the default branch|it lands after the layer under it|the last survey did not read its branch|the last survey saw no open PR for it|it is proof work)/;

export function inboxTurn({ yolo, asked, models, lastPull = null, refused = null }) {
  if (!yolo?.on || asked.on === false || asked.project?.paused) return 'user';
  if (lastPull || refused) return 'user';
  const holds = [...holdsOf({ ...asked, models, readiness: { ...asked.readiness, ready: true } })];
  if (!holds.length) return asked.readiness.ready || asked.ownReadiness ? 'yolo' : 'hobkin';
  if (holds.some(({ hobkin, why }) => hobkin && IN_FLIGHT_HOBKIN.test(why))) return 'hobkin';
  if (holds.some(({ raise, model, needsReview, hobkin, again }) => !raise && !model && !needsReview && !hobkin && !again)) return 'user';
  if (holds.some(({ hobkin, again }) => hobkin || again)) return 'hobkin';
  if (holds.some(({ raise }) => raise)) return canGoBack(asked.item, foundOf(asked, models)) ? 'agent' : 'user';
  if (holds.some(({ needsReview }) => needsReview)) return 'hobkin';
  return mayAskForModel(asked.item) ? 'agent' : 'user';
}

/**
 * A change that waits only for what its own agent can put right goes back to it with those reasons (`raise.mjs`). A machine no model covers yet is
 * asked for by itself once nothing else holds the change (`askForModel`), and its rating comes once it is back, so neither is among them.
 */
function sendBack(root, { asked, models, holds, now }) {
  const own = holds.filter(({ raise }) => raise);
  if (!own.length || asked.on === false || asked.project?.paused || whoseTurn({ asked, models, holds }) !== 'agent') return;
  askToRaise(root, { slug: asked.row.slug, item: asked.item, holds: own, found: foundOf(asked, models), limits: limitsOf(asked.rules), now });
}

/** Each change the landing list names, as `<project>:<item>`: null for one it would let go, and otherwise why it leaves it out. */
export function landingReasons(root) {
  const { landable, leftOut } = landingList(root);
  return new Map([...landable.map(({ slug, item }) => [`${slug}:${item}`, null]), ...leftOut.map(({ slug, item, why }) => [`${slug}:${item}`, why])]);
}

function askedProjectContext(root, slug) {
  return readOnce(`askedProject:${root}:${slug}`, () => {
    const mode = readMode(root);
    const allRules = readOnce(`yoloAllRules:${root}`, () => rulesOf(root, null, mode));
    const project = readProject(root, slug);
    const repo = project?.path ?? paths(root, slug).clone;
    return {
      on: yoloOnProject(root, slug, mode),
      project,
      readiness: readinessOf(root, slug),
      machines: readMachines(root, slug)?.machines,
      allowNoHostedCi: noHostedCiWithLocalTests(repo),
      rules: { ...allRules, ...projectRulesOf(mode, slug) },
    };
  });
}

/** What `whyItAsks` reads of one waiting row, with the models covering it apart, as the pass and YOLO mode's report read it. */
export function askedOf(root, { yolo, landing, row, item, unit, now = Date.now(), readProperties = readVerification }) {
  const key = `${row.slug}:${row.item}`;
  const properties = fullHead(unit?.sha) ? { head: unit.sha, rows: readProperties(root, row.slug, unit.sha) } : { head: null, rows: [] };
  const ctx = askedProjectContext(root, row.slug);
  const asked = {
    yolo,
    on: ctx.on,
    project: ctx.project,
    readiness: ctx.readiness,
    landable: landing.get(key) === null,
    leftOut: landing.get(key) ?? null,
    row,
    item,
    unit,
    unmodeled: unmodeledIn(ctx.machines, unit),
    properties,
    proof: proofWaitOf(root, row.slug, item, unit),
    ownReadiness: isImprovementWork(root, row.slug, item),
    tested: item.state === 'branch' ? suiteHold(item, unit, { tests: readBar(root, row.slug)?.tests, mayLoseTests: ctx.rules.deletedTestsMayMerge, now }) : null,
    monitored: MONITORING.some(name => ctx.readiness.parts[name].recorded),
    allowNoHostedCi: ctx.allowNoHostedCi,
    rules: ctx.rules,
    now,
  };
  return { asked, models: changeModels(root, row.slug, unit) };
}

/** Every finished change that may merge by itself, as the pass and YOLO mode's report read them: local branches first, then pull requests. */
export const waitingToMerge = (root, now) => [...weighedRows(root, now), ...pullCandidates(root)];

// While the tests of a default branch fail, only the change that makes them pass can land there, so it is tried first.
const suiteFixesFirst = rows => rows.toSorted((first, second) => Number(fixesTheSuite(second.item)) - Number(fixesTheSuite(first.item)));

/** YOLO mode's switch while anything may merge by itself at all, with Work mode running, or null. */
function yoloNow(root, now) {
  const mode = readMode(root);
  const yolo = readYolo(root, mode);
  return yolo.on && !whyWorkModeWaits(mode, now) ? yolo : null;
}

/** A listed change as its item is now, or null when it is that change no more: the user merged it or said no, or an agent is back on it. */
function asItIsNow(root, { row, item }) {
  const fresh = readItems(root, row.slug).find(({ id }) => id === item.id);
  return fresh?.state === item.state && fresh.branch === item.branch ? fresh : null;
}

/**
 * A change with everything that says whether it may merge read again, or null when nothing merges any more or it is another change now. The checks
 * before a merge take minutes, and the user may have turned a switch off, changed a rule or answered the change meanwhile.
 */
function readAgain(root, { row, item, unit, now, readProperties }) {
  const yolo = yoloNow(root, now);
  const fresh = asItIsNow(root, { row, item });
  if (!yolo || !fresh) return null;
  const { asked, models } = askedOf(root, { yolo, landing: landingReasons(root), row, item: fresh, unit, now, readProperties });
  return { asked, models, holds: [...holdsOf({ ...asked, models })] };
}

const counted = (counts, slug) => counts.get(slug) ?? 0;
const countOne = (counts, slug) => counts.set(slug, counted(counts, slug) + 1);

/**
 * Merges what may merge by itself, as many changes a project as its settings allow (one by default), and answers a report of each. `handOff` gives
 * a deploy to the main agent, `gh` reaches the code host, `suite` runs a project's own tests on a commit, and `signal` ends such a run as Hobkin
 * closes. The tests take minutes, so they run for as many changes of a project as may merge there in a pass, whether those pass or not, and the
 * switches are read again for each change and right before it merges. While YOLO mode is on it also files the readiness work of any project that
 * has none yet. A merge on a project still getting ready hands on no deploy, and neither does a pull request whose merge commit the host did not
 * say, so that merge is asked about like any other.
 */
export async function yoloPass(root, { now = Date.now(), handOff, gh = defaultPullGh, only = null, readProperties = readVerification, suite = checkSuites, signal = null } = {}) {
  // From the first pass on, each project's switch is written down, so one taken on Work later starts off.
  settleSwitches(root);
  if (!readYolo(root).on) return [];
  if (!only) prepareProjects(root, now);
  if (!yoloNow(root, now)) return [];

  let landing = null;
  const reports = [];
  const mergedOn = new Map();
  const testedOn = new Map();
  let signedIn = null;
  const user = () => (signedIn ??= signedInUser(gh));
  for (const { row, item: listed, unit } of suiteFixesFirst(waitingToMerge(root, now))) {
    const yolo = yoloNow(root, now);
    if (!yolo || signal?.aborted) break;
    const { slug } = row;
    if (only && !only.some(wake => wake.slug === slug && wake.item === listed.id && wake.head === unit?.sha)) continue;
    // The one before it may have taken minutes, and the user may have answered this one meanwhile.
    const item = asItIsNow(root, { row, item: listed });
    if (!item) continue;
    landing ??= landingReasons(root);
    const { asked, models } = askedOf(root, { yolo, landing, row, item, unit, now, readProperties });
    if (counted(mergedOn, slug) >= asked.rules.mergesAPass) continue;
    const holds = [...holdsOf({ ...asked, models })];
    if (holds.length) {
      askForModel(root, { asked, models, now });
      sendBack(root, { asked, models, holds, now });
      continue;
    }

    const lookAgain = () => readAgain(root, { row, item, unit, now, readProperties });
    const mayStart = () => lookAgain()?.holds.length === 0;
    landing = null;
    let landed;
    if (item.state === 'pr') {
      landed = await mergeOwnPull(root, { row, item, unit, gh, user, mayStart, suite, signal, now });
    } else if (counted(testedOn, slug) < asked.rules.mergesAPass) {
      const mayLoseTests = asked.rules.deletedTestsMayMerge;
      const checked = await landChecked(root, { slug, item, head: unit.sha, suite, mayStart, mayLoseTests, signal, now });
      if (checked.ran) countOne(testedOn, slug);
      ({ landed } = checked);
    }
    if (!landed) {
      // Its agent hears at once what its tests just said, and not half an hour later at the next survey.
      const left = lookAgain();
      if (left) sendBack(root, { ...left, now });
      continue;
    }
    countOne(mergedOn, slug);
    const { project, readiness } = asked;
    // A merge that made every broken model hold has the default branch checked again at once, and does not wait the week.
    if (readiness.brokenModels?.length) askRecheck(root, slug, readiness.brokenModels, readUnmerged(root).projects[slug]?.models?.head);
    const deploys = Boolean(landed.target) && readiness.ready;
    const { pr = null, relied = null } = landed;
    reports.push(report(root, { project, item, head: unit.sha, target: landed.target ?? unit.sha, pr, relied, readiness, handOff: deploys ? handOff : undefined, now }));
  }
  return reports;
}
