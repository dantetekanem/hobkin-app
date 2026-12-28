import { readBar } from './bar.mjs';
import { whyWorkModeWaits } from './controls.mjs';
import { nameOf } from './names.mjs';
import { oneRead } from './one-read.mjs';
import { fileRaises, FRESH_MISSES, ratedBlind } from './raise.mjs';
import { readMode } from './store.mjs';
import { askedOf, landingReasons, limitsOf, waitingToMerge, whoseTurn } from './yolo-pass.mjs';
import { MONITORING } from './yolo-parts.mjs';
import { floorsOf, rulesOf } from './yolo-rules.mjs';
import { isImprovementWork, mainModels, readinessAtRest, readinessOf, readYolo, startReadinessAgain, yoloProjects } from './yolo.mjs';

/**
 * What the owner's survey does for the projects YOLO mode is on for once the pass has merged what may merge (106-self-improvement): which of the
 * work Hobkin filed to make a project better is left to the user, and the next improvement of each project, from what Hobkin found on its default
 * branch and what its reviews keep finding low (`raise.mjs`).
 */

/** Whether a change of Hobkin's own is the user's now. On a project they stopped, nothing is asked of them. */
const isLeft = ({ asked, models }) => asked.on !== false && !asked.project?.paused && whoseTurn({ asked, models }) === 'user';

/**
 * The improvement work that waits for the user, as `<project>:<item>`. Only this is offered as a pull request (`openReadinessPulls`), and it holds
 * no other improvement back (`fileRaises`).
 */
export function leftToTheUser(root, now = Date.now()) {
  return oneRead(() => {
    const yolo = readYolo(root);
    if (!yolo.on) return new Set();
    const landing = landingReasons(root);
    const left = waitingToMerge(root, now)
      .filter(({ row, item }) => isImprovementWork(root, row.slug, item))
      .filter(({ row, item, unit }) => isLeft(askedOf(root, { yolo, landing, row, item, unit, now })));
    return new Set(left.map(({ row, item }) => `${row.slug}:${item.id}`));
  });
}

/** What `fileRaises` goes by for one project: what Hobkin's own check of its default branch found, each model that breaks there, and the user's rules. */
function standingOf(root, project, mode) {
  const rules = rulesOf(root, project.slug, mode);
  const { state, line, failing, head, since = null } = readBar(root, project.slug)?.tests ?? {};
  return {
    project,
    bar: state ? { outcome: state, line, failing, commit: head, since } : null,
    brokenModels: mainModels(root, project.slug).filter(model => model.state === 'broken').map(({ spec }) => spec),
    floors: floorsOf(rules),
    lowestRate: rules.lowestRate,
    limits: limitsOf(rules),
  };
}

/**
 * Hobkin checks the tests and the way back of a project itself, so one can be ready with nothing known of its monitoring. A rule then puts the
 * visibility of every change there under its floor: none ever lands, and no review says why. Finding that out is readiness work, so it starts once
 * more, a week after it ended or got nowhere, when three changes were scored so since. Answers it as something filed.
 */
function lookAtMonitoring(root, { project, floors }, now) {
  const { slug } = project;
  const { parts } = readinessOf(root, slug);
  const work = MONITORING.some(name => parts[name].recorded) ? null : readinessAtRest(root, slug, now);
  if (!work || ratedBlind(root, slug, { floors, since: work.updatedAt }) < FRESH_MISSES) return [];
  startReadinessAgain(root, slug, work, now);
  return [{ slug, name: nameOf(project), id: work.id, title: work.title }];
}

/** Files the next improvement of each project YOLO mode is on for, and answers what it filed. Nothing is filed while Work mode is off or paused. */
export function fileImprovements(root, { left, now = Date.now() }) {
  const projects = oneRead(() => {
    const mode = readMode(root);
    return whyWorkModeWaits(mode, now) ? [] : yoloProjects(root, mode).map(project => standingOf(root, project, mode));
  });
  if (!projects.length) return [];
  return [...projects.flatMap(standing => lookAtMonitoring(root, standing, now)), ...fileRaises(root, { now, projects, left })];
}
