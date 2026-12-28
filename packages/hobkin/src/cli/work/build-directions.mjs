import { readFileSync } from 'node:fs';

import { browserSection } from '../browser-prompt.mjs';
import { RAISE_KEY, READY_KEY } from './improvement-keys.mjs';

/*
 * The directions of a build in the `pulse` arm (097-build-pulse). Today's two prompts say everything to every run. Here a
 * run reads a short ground and core, then only the parts its own item needs: a review reads the review's, a `pr-fix` its
 * own. What only some changes need, such as a stack or a flag, is a guide the run prints when it gets there (`guide.mjs`).
 */

/** The guides a build's directions name, which its request carries as `work.guides`. */
export const BUILD_GUIDES = Object.freeze(['ask', 'model', 'proofs', 'stack', 'flags']);

// A part that is also a guide is read from the guide's own file, so a run sent to model reads what `hobkin guide model` prints.
const GUIDE_PARTS = ['model', 'proofs'];

/** Every part an item can add after the ground and the core. */
export const BUILD_PARTS = Object.freeze([
  'order', 'item', 'review', 'note', 'resume', 'issue', 'acceptance', 'pr-fix', 'yolo-ready', 'model-asked', 'raise-asked', ...GUIDE_PARTS,
]);

// What the start of a key says the work is: a state machine's model, or tests. Hobkin files both kinds to raise a project too (106-self-improvement).
const MODEL_WORK = ['machine:', `${RAISE_KEY}model:`];
const TEST_WORK = ['safety:', `${RAISE_KEY}coverage:`, `${RAISE_KEY}proof:`];

const texts = new Map();

/** One part's words. Only a part this module knows is read, since its name becomes a path. */
export function partText(name) {
  if (name !== 'ground' && name !== 'core' && !BUILD_PARTS.includes(name)) throw Error('Unsupported build part.');
  if (!texts.has(name)) {
    const file = GUIDE_PARTS.includes(name) ? `../../prompts/${name}-guide.md` : `../../prompts/build/${name}.md`;
    texts.set(name, readFileSync(new URL(file, import.meta.url), 'utf8').trim());
  }
  return texts.get(name);
}

const given = value => value !== undefined && value !== null && value !== false && value !== '';

/**
 * The parts one item's run reads after the ground and the core, in the order it reads them. `checklist` says the item's
 * brief holds an acceptance checklist, which only the caller can tell (`acceptanceCriteria`, controls.mjs).
 */
export function buildPartsFor(item = {}, { checklist = false } = {}) {
  // A model Hobkin sent back for is the whole run: nothing else is built in it.
  if (given(item.modelAsked)) return ['model-asked', 'model'];

  const resumed = item.attempts > 0 || given(item.workCheckpoint) ? ['resume'] : [];
  // A finished change that came back to be raised. The readiness item can hold one too, on its own branch, and then its run checks no readiness.
  const raise = given(item.raiseAsked) ? ['raise-asked'] : [];
  // These two are jobs of their own, with their own way of ending.
  if (item.key === READY_KEY && !raise.length) return ['yolo-ready', ...resumed];
  if (item.kind === 'pr-fix') return ['pr-fix', ...resumed];

  const closing = [...(given(item.issue) ? ['issue'] : []), ...(checklist ? ['acceptance'] : [])];
  // A review builds nothing new, so it reads no order of building and nothing about an earlier build's attempts.
  if (item.reviewAsked === true) return ['item', 'review', ...raise, ...closing];

  const isFor = work => work.some(own => String(item.key ?? '').startsWith(own));
  const models = isFor(MODEL_WORK);
  return [
    'order', 'item',
    ...(given(item.workNote) ? ['note'] : []),
    ...raise,
    ...resumed,
    ...closing,
    ...(models ? ['model'] : []),
    // Work that is only models and tests lands by itself, so its run reads how (050-proof-lane, 099-safety-work).
    ...(models || isFor(TEST_WORK) ? ['proofs'] : []),
  ];
}

/** The whole of a build's directions: the ground, the core and the parts given, each one this module knows, once. */
export function buildDirectionsOf(parts, { nativeBrowser = false } = {}) {
  const known = Array.isArray(parts) && parts.length > 0 && parts.every(part => BUILD_PARTS.includes(part)) && new Set(parts).size === parts.length;
  if (!known) throw Error('Unsupported build part.');

  const browser = browserSection('background', nativeBrowser ? 'native' : 'default');
  const ground = partText('ground').replace('{browser}', () => browser);
  return `${[ground, partText('core'), ...parts.map(partText)].join('\n\n')}\n`;
}
