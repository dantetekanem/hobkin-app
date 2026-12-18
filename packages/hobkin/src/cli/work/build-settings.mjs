/**
 * The choices about how Work builds and checks (097-build-pulse, 098-check-evidence, 099-safety-work), each for all of
 * Work with a project's own in its place. Which directions a do run reads: `classic` is the two prompts every run read
 * before, `pulse` is the short page with signals, and `split` puts each item in one of the two by its id. Whether a
 * check that already ran for the same content runs again: `again` is every reader running its own, `once` reads what is
 * known first, and `hosted` is `once` with no test run in the review's own checkout. And whether a project that is not
 * ready builds its own safety net: `on` files it work that pins what it does with tests and models.
 *
 * Each starts at what Work did before, so nothing changes until the user says.
 */
import { createHash } from 'node:crypto';
import { readMode, readProject, setProjectChoice, writeMode } from './store.mjs';

export const BUILD_ARMS = Object.freeze(['classic', 'pulse', 'split']);
export const CHECK_MODES = Object.freeze(['again', 'once', 'hosted']);
export const SAFETY_MODES = Object.freeze(['off', 'on']);

function chosen(root, slug, key, allowed, { project, mode } = {}) {
  const own = slug ? (project !== undefined ? project?.[key] : readProject(root, slug)?.[key]) : null;
  if (allowed.includes(own)) return own;
  const all = (mode !== undefined ? mode : readMode(root))[key];
  return allowed.includes(all) ? all : allowed[0];
}

function choose(root, key, allowed, value, slug) {
  if (value !== null && !allowed.includes(value)) throw Error(`Say one of: ${allowed.join(', ')}.`);
  if (!slug) {
    writeMode(root, { [key]: value ?? allowed[0] });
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

/** Whether a project that is not ready gets safety work: the project's own choice, else Work's, else `off`. */
export const safetyOn = (root, slug, preloaded) => chosen(root, slug, 'safety', SAFETY_MODES, preloaded) === 'on';

/** `value` null puts a project back on what all of Work does. */
export const setSafety = (root, value, { slug = null } = {}) => choose(root, 'safety', SAFETY_MODES, value, slug);
