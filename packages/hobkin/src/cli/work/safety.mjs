/**
 * Safety work (099-safety-work). A project that is not ready cannot merge by itself, and what it lacks is most often the net of tests and
 * models that would make a change there safe to land. With the user's yes, Work starts building that net at once: each survey files one
 * area of it on each code project Work runs that is not paused and not ready, as proof work that lands by itself and never deploys
 * (050-tla-proofs). YOLO mode on for a project is that yes too, until the user says otherwise by name, and then an area is filed only while
 * Work runs (106-self-improvement). Its settings and readiness are untouched: safety work only adds tests and models.
 *
 * One area is one item, a chore of low impact and large effort, so it sits two grades under its project, after the user's own work, and the
 * hours and the day's cap hold it like any new work. The next area is filed only once the last one landed, and a day after it was filed. A
 * run's word that nothing worth a test is left, and the user's no to an area, end it on that project.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readVersioned } from '../file-version.mjs';
import { SAFETY_MODES, safetyOn, safetySaid, setSafety } from './build-settings.mjs';
import { reply, whyWorkModeWaits } from './controls.mjs';
import { findProject, nameOf } from './names.mjs';
import { oneRead } from './one-read.mjs';
import { chosenProjects, fileItem, isGoal, readItems, readMode } from './store.mjs';
import { readinessOf, readYolo } from './yolo.mjs';

const KEY = 'safety:tests:';
const DAY_MS = 24 * 60 * 60 * 1000;
// An area still being built holds the next, so a project has one at a time.
const AT_WORK = ['open', 'doing', 'stuck', 'waiting', 'branch', 'pr'];
// Only an area that landed lets the next come. Done, declined, dropped or anything else ends safety work on that project.
const LANDED = 'merged';

const BRIEF_PATH = fileURLToPath(new URL('../../prompts/safety-brief.md', import.meta.url));
const briefCache = new Map();
const brief = () => readVersioned(briefCache, BRIEF_PATH, () => readFileSync(BRIEF_PATH, 'utf8').trim(), 4);

/** Whether a project gets its next area now: there is none yet, or none is at work and the last one landed and was filed a day or more ago. */
function nextAreaDue(items, now) {
  const areas = items.filter(({ key }) => key?.startsWith(KEY));
  if (!areas.length) return true;
  if (areas.some(({ state }) => AT_WORK.includes(state))) return false;
  const last = areas.reduce((newest, area) => (Date.parse(area.at) > Date.parse(newest.at) ? area : newest));
  return last.state === LANDED && now - Date.parse(last.at) >= DAY_MS;
}

/** A project whose readiness cannot be read is left for the next survey, so it never costs the projects after it their area. */
function readyOrUnread(root, slug) {
  try {
    return readinessOf(root, slug).ready;
  } catch {
    return true;
  }
}

/**
 * Files the next area of safety work on each code project Work runs where it is on, that is not paused, and that is not ready, and answers the
 * items filed, each with its project's slug and name. Readiness is read last, since it is the dearest to read.
 */
export function fileSafetyWork(root, { now = Date.now() } = {}) {
  const toFile = oneRead(() => {
    const mode = readMode(root);
    const waits = Boolean(whyWorkModeWaits(mode, now));
    const key = `${KEY}${new Date(now).toISOString().slice(0, 10)}`;
    const candidates = [];
    for (const project of chosenProjects(root)) {
      const known = { project, mode };
      if (isGoal(project) || project.paused === true || !safetyOn(root, project.slug, known)) continue;
      // The user's own word files it at any time. What only follows YOLO mode waits while Work does, like the rest of that mode.
      if (waits && !safetySaid(root, project.slug, known)) continue;
      const items = readItems(root, project.slug);
      if (!nextAreaDue(items, now)) continue;
      if (readyOrUnread(root, project.slug)) continue;
      if (items.some(item => item.key === key)) continue;
      candidates.push({ project, key });
    }
    return candidates;
  });
  const filed = [];
  for (const { project, key } of toFile) {
    const item = fileItem(root, project.slug, {
      key, kind: 'chore', impact: 'low', effort: 'large', title: `Pin one area of ${nameOf(project)} with tests`, brief: brief(),
    }, now);
    filed.push({ slug: project.slug, name: nameOf(project), ...item });
  }
  return filed;
}

const NET = 'gets one area pinned with tests and models at a time, a day apart and after the user\'s own work, and what passes lands by itself with nothing deployed';
const SAYS = {
  off: 'no project gets work to build its safety net',
  on: `each code project that is not ready ${NET}`,
  yolo: `each code project YOLO mode is on for and that is not ready ${NET}`,
};

/** `a`, `a and b`, `a, b and c`. */
const listed = names => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);

/** `work safety [off|on] [--project slug]`: what safety work is, or the user's choice of it for all of Work or one project. On files at once. */
export function safetyCommand(root, args, { now = Date.now() } = {}) {
  const usage = `Usage: hobkin work safety [${SAFETY_MODES.join(' | ')}] [--project slug]. Say one of: ${SAFETY_MODES.join(', ')}.`;
  const words = [...args];
  const at = words.indexOf('--project');
  const reference = at < 0 ? null : words.splice(at, 2)[1];
  if ((at >= 0 && !reference) || words.length > 1) throw Error(usage);
  const value = words[0] ?? null;
  if (value !== null && !SAFETY_MODES.includes(value)) throw Error(usage);

  const project = reference ? findProject(root, reference) : null;
  if (value !== null) setSafety(root, value, { slug: project?.slug ?? null });
  const safety = safetyOn(root, project?.slug ?? null) ? 'on' : 'off';
  // Until the user says, all of Work has no one answer: it is on for each project YOLO mode is on for.
  const follows = !project && !safetySaid(root, null) && readYolo(root).on;
  const filed = value === 'on' ? fileSafetyWork(root, { now }) : [];
  const where = project ? `on ${project.slug}` : 'for all of Work';
  const told = filed.length ? ` Filed it on ${listed(filed.map(({ name }) => name))}.` : '';
  const stands = follows ? `Safety work follows YOLO mode: ${SAYS.yolo}` : `Safety work ${value === null ? 'is' : 'is now'} ${safety} ${where}: ${SAYS[safety]}`;
  return reply(`${stands}.${told}`, {
    safety, ...(project ? { project: project.slug } : {}), ...(value === 'on' ? { filed } : {}),
  });
}
