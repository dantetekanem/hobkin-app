/**
 * The choices about how Work builds and checks (097-build-pulse, 098-check-evidence, 099-safety-work), each for all of
 * Work with a project's own in its place. Which directions a do run reads: `classic` is the two prompts every run read
 * before, `pulse` is the short page with signals, and `split` puts each item in one of the two by its id. Whether a
 * check that already ran for the same content runs again: `again` is every reader running its own, `once` reads what is
 * known first, and `hosted` is `once` with no test run in the review's own checkout. And whether a project that is not
 * ready builds its own safety net: `on` files it work that pins what it does with tests and models.
 *
 * The first two start at what Work did before, so nothing changes until the user says. The last follows YOLO mode's
 * switches until the user says, since that mode gets a project ready by building what it lacks (106-self-improvement).
 */
import { createHash } from 'node:crypto';
import { readMode, readProject, setProjectChoice, writeMode } from './store.mjs';

export const BUILD_ARMS = Object.freeze(['classic', 'pulse', 'split']);
export const CHECK_MODES = Object.freeze(['again', 'once', 'hosted']);
export const SAFETY_MODES = Object.freeze(['off', 'on']);

// What the user said, for the project or else for all of Work, or null where they said neither.
function said(root, slug, key, allowed, { project, mode } = {}) {
  const own = slug ? (project !== undefined ? project?.[key] : readProject(root, slug)?.[key]) : null;
  if (allowed.includes(own)) return own;
  const all = (mode !== undefined ? mode : readMode(root))[key];
  return allowed.includes(all) ? all : null;
}

const chosen = (root, slug, key, allowed) => said(root, slug, key, allowed) ?? allowed[0];

function choose(root, key, allowed, value, slug) {
  if (value !== null && !allowed.includes(value)) throw Error(`Say one of: ${allowed.join(', ')}.`);
  if (!slug) {
    writeMode(root, { [key]: value });
    return;
  }
  if (!readProject(root, slug)) throw Error(`Unknown project: ${slug}. hobkin work projects lists them.`);
  setProjectChoice(root, slug, { [key]: value });
}

/** What the user chose for a project's do runs: its own choice, else Work's, else `classic`. */
export const buildSetting = (root, slug) => chosen(root, slug, 'build', BUILD_ARMS);

/** `value` null puts a project back on what all of Work does. */
export const setBuild = (root, value, { slug = null } = {}) => choose(root, 'build', BUILD_ARMS, value, slug);

/**
 * The arm one item's runs are in. With `split`, an item is in the same arm on every run and on every machine: the arm
 * comes from its id alone, so about half of a project's items read each.
 */
export function armOf(root, slug, itemId) {
  const setting = buildSetting(root, slug);
  if (setting !== 'split') return setting;
  return createHash('sha256').update(String(itemId)).digest()[0] % 2 === 0 ? 'pulse' : 'classic';
}

/** Whether a check that ran for the same content runs again: the project's own choice, else Work's, else `again`. */
export const checksMode = (root, slug) => chosen(root, slug, 'checks', CHECK_MODES);

export const setChecks = (root, value, { slug = null } = {}) => choose(root, 'checks', CHECK_MODES, value, slug);

/** What the user said of safety work, `on` or `off`: the project's own choice, else Work's, or null while they said neither. */
export const safetySaid = (root, slug, preloaded) => said(root, slug, 'safety', SAFETY_MODES, preloaded);

/** Whether a project that is not ready gets safety work: what the user said, or, until they do, whether YOLO mode is on for it. */
export function safetyOn(root, slug, preloaded = {}) {
  const choice = safetySaid(root, slug, preloaded);
  if (choice) return choice === 'on';
  const { yolo, yoloProjects } = preloaded.mode ?? readMode(root);
  return yolo?.on === true && yoloProjects?.[slug] === true;
}

/** `value` null puts a project back on what all of Work does, and all of Work back on following YOLO mode. */
export const setSafety = (root, value, { slug = null } = {}) => choose(root, 'safety', SAFETY_MODES, value, slug);
