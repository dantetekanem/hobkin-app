import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backgroundDirections, workDirections } from '../src/cli/harnesses.mjs';
import { durableDirections } from '../src/cli/hobkins.mjs';

/**
 * The most hobkin says to each kind of agent before its work, in characters, without the user's own directions and
 * memories. A thousand are about 230 tokens at the start of every conversation. When one is over, move what only some
 * turns need to a guide (`hobkin guide <topic>`) before you raise its limit. 103-lean-start.
 */
const MOST_CHARS = {
  durable: 12_500, routine: 17_000, 'session-job': 23_500, 'work-discover': 25_500, 'work-look': 27_500, 'work-do': 35_000,
};
const directions = {
  durable: () => durableDirections('feedface', { directions: '', memories: '', nativeBrowser: true, phone: true }),
  routine: () => backgroundDirections({ nativeBrowser: true }),
  'session-job': () => workDirections('session-job', { nativeBrowser: true }),
  'work-discover': () => workDirections('work-discover', { nativeBrowser: true }),
  // A look and a build read only the parts for what their run is about, so these are one common run of each.
  'work-look': () => workDirections('work-look', { nativeBrowser: true, workAbout: ['security'] }),
  'work-do': () => workDirections('work-do', { nativeBrowser: true, workAbout: ['order', 'item'] }),
};

test('what hobkin says to each kind of agent stays under its limit', () => {
  for (const [kind, most] of Object.entries(MOST_CHARS)) {
    const { length } = directions[kind]();
    assert.ok(length > 1000 && length <= most, `${kind}: ${length} characters, and its limit is ${most}`);
  }
});
