import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileVersion, statVersion } from './file-version.mjs';
import { Type } from 'typebox';
import { Check } from 'typebox/value';
import { defineTool } from '@earendil-works/pi-coding-agent';
import { decidedSection, readDecided } from './decided.mjs';
import { directionsSection, readDirections } from './directions.mjs';
import { writePrivate } from './reports.mjs';
import { readPersona } from './config.mjs';
import { composePersonaPrompt } from './persona.mjs';
import { MAIN_INDEX_BYTES, memoryIndex } from './memories.mjs';

const MAX_ITEMS = 20;
const MAX_ITEM_LENGTH = 200;
const MAX_FILE_BYTES = 65536;

const line = maxLength => Type.String({ minLength: 1, maxLength, pattern: '^[^\\x00-\\x1f\\x7f-\\x9f]+$' });
const parameters = Type.Object({
  action: Type.Union([Type.Literal('add'), Type.Literal('replace'), Type.Literal('remove')]),
  item: Type.Optional(line(MAX_FILE_BYTES)),
  text: Type.Optional(line(MAX_ITEM_LENGTH)),
}, { additionalProperties: false });

const memoryPath = root => join(root, 'memory.md');
const bulletList = items => items.map(item => `- ${item}`).join('\n');

function parseItems(body) {
  return body.toString('utf8').split('\n')
    .map(entry => entry.replace(/^\s*[-*]\s+/, '').trim())
    .filter(Boolean);
}

/** The file revision and exact bytes are read together. File identity prevents an old receipt
 * from becoming current again if a later writer happens to restore the same words. */
export function memoryListSnapshot(root) {
  const file = memoryPath(root);
  const { stat, version: identity } = statVersion(file);
  if (stat && (!stat.isFile() || stat.size > BigInt(MAX_FILE_BYTES))) throw Error('Memory must be a regular bounded file.');
  const body = stat ? readFileSync(file) : Buffer.alloc(0);
  // If no list exists, the containing directory's revision also notices an intervening creation/deletion.
  const parent = stat ? null : lstatSync(root, { bigint: true, throwIfNoEntry: false });
  if (body.length > MAX_FILE_BYTES || fileVersion(file) !== identity) throw Error('The list changed while it was read.');
  const missing = parent ? `missing:${parent.dev}:${parent.ino}:${parent.mtimeNs}:${parent.ctimeNs}` : 'missing';
  return { body, items: parseItems(body), missing: !stat, version: createHash('sha256').update(identity ?? missing).update(body).digest('hex') };
}

const storedItems = root => memoryListSnapshot(root).items;

/** The bounded list agents see. A hand-edited file may hold more. */
export const readMemory = root => storedItems(root)
  .slice(0, MAX_ITEMS)
  .map(item => item.slice(0, MAX_ITEM_LENGTH));

/** Bytes of agent memory on disk: the shared list plus each check's own file. */
export function memoryBytes(root) {
  const size = file => {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    return stat?.isFile() ? stat.size : 0;
  };
  const checks = join(root, 'checks');
  const ids = lstatSync(checks, { throwIfNoEntry: false })?.isDirectory() ? readdirSync(checks) : [];
  const checkFiles = ids.map(id => join(checks, id, 'memory.md'));
  return [memoryPath(root), ...checkFiles].reduce((total, file) => total + size(file), 0);
}

function applyChange(items, { action, item, text }) {
  if (action === 'add' && items.length >= MAX_ITEMS) {
    throw Error(`Memory is full at ${MAX_ITEMS} items. Replace or remove one first.`);
  }
  if (action === 'add') return [...items, text.trim()];
  if (!items.includes(item)) throw Error('Memory has no item with that exact text.');
  if (action === 'remove') return items.filter(entry => entry !== item);
  return items.map(entry => (entry === item ? text.trim() : entry));
}

/** Every item the list holds as written, for the window, which changes one by its exact text. */
export const readMemoryItems = root => storedItems(root);

/** A fingerprint of the list's file revision, so a change made meanwhile is not lost. */
export const memoryListVersion = root => memoryListSnapshot(root).version;

/** Write only the exact observed revision and return the resulting snapshot. */
export function writeMemoryListSnapshot(root, before, body) {
  if (Buffer.byteLength(body) > MAX_FILE_BYTES) throw Error('Memory must be a regular bounded file.');
  if (memoryListVersion(root) !== before.version) throw Error('The list changed since you opened it.');
  writePrivate(memoryPath(root), body, () => {
    // The private temporary file itself advances a directory's missing-list revision. A file appearing before
    // commit is still a conflict; a present list can use its full revision throughout.
    if (before.missing ? lstatSync(memoryPath(root), { throwIfNoEntry: false }) : memoryListVersion(root) !== before.version) {
      throw Error('The list changed since you opened it.');
    }
  });
  const after = memoryListSnapshot(root);
  if (!after.body.equals(Buffer.from(body))) throw Error('The list changed after the write.');
  return after;
}

/** Exact native selection, with one-based row and words from that revision. */
export function nativeMemoryListChange(root, before, { action, row, item, text }) {
  const request = { action, ...(item === undefined ? {} : { item }), ...(text === undefined ? {} : { text }) };
  if (!Check(parameters, request) || (action !== 'remove' && !text?.trim())
    || (action !== 'add' && !item)) throw Error(`Invalid memory change: use one line of at most ${MAX_ITEM_LENGTH} characters; replace and remove need the exact item.`);
  const next = [...before.items];
  if (action === 'add') {
    if (row !== undefined || item !== undefined) throw Error('Add does not name a row.');
    if (next.length >= MAX_ITEMS) throw Error(`Memory is full at ${MAX_ITEMS} items. Replace or remove one first.`);
    next.push(text.trim());
  } else {
    if (row === undefined) {
      // Older native callers supplied words alone. Never change several equal rows.
      const matches = next.flatMap((entry, index) => entry === item ? [index + 1] : []);
      if (matches.length !== 1) throw Error('Memory has no item with that exact text, or it names more than one row.');
      row = matches[0];
    }
    if (!Number.isSafeInteger(row) || row < 1 || row > next.length || next[row - 1] !== item) throw Error('Memory has no item with that exact text at the selected row.');
    if (action === 'remove') next.splice(row - 1, 1);
    else next[row - 1] = text.trim();
  }
  if (next.length === before.items.length && next.every((entry, index) => entry === before.items[index])) throw Error('Nothing changed.');
  return writeMemoryListSnapshot(root, before, next.length ? `${bulletList(next)}\n` : '');
}

/** One change to the list by the tool's rules, written at once. It answers the items the list holds after it. */
export function changeMemoryList(root, request) {
  const needsText = request?.action !== 'remove';
  if (!Check(parameters, request) || (needsText && !request.text?.trim())
    || (request.action !== 'add' && !request.item)) {
    throw Error(`Invalid memory change: use one line of at most ${MAX_ITEM_LENGTH} characters; replace and remove need the exact item.`);
  }
  const items = applyChange(storedItems(root), request);
  writePrivate(memoryPath(root), items.length ? `${bulletList(items)}\n` : '');
  return items;
}

export function createMemoryTool(root) {
  return defineTool({
    name: 'hobkin_memory',
    label: 'Hobkin memory',
    description: `Change the user's short list of things that matter, kept across Hobkin conversations. `
      + `Add an item, or replace or remove one by its exact text. Holds at most ${MAX_ITEMS} one-line items.\n\n`
      + 'Write each item as one concrete line that makes sense on its own, with absolute dates. Replace an item when something changes, '
      + 'remove it once it is resolved or stale, and when the list is full, merge or remove the least important one. Leave out task logs, '
      + 'reasoning, one-off details, and anything that belongs in notes, a report or a routine. Never store secrets, credentials or payment details.',
    parameters,
    async execute(_id, request) {
      const items = changeMemoryList(root, request);
      const summary = `Memory holds ${items.length} of ${MAX_ITEMS} items.\n${bulletList(items)}`.trim();
      return { content: [{ type: 'text', text: summary }], details: { items } };
    },
  });
}

export const memorySection = items => `## Current memory\n\n${items.length ? bulletList(items) : 'Memory is empty.'}`;

const PERSONA_TAG = /^<hobkin-persona>\n([\s\S]*)\n<\/hobkin-persona>$/;
/** The persona's text as `composePersonaPrompt` adds it, without its own tag, since Pi wraps a section in a tag of its name. */
const personaText = persona => {
  const added = composePersonaPrompt('', persona).trim();
  return added.match(PERSONA_TAG)?.[1] ?? added;
};

/** One section of the prompt Pi builds, or none when its text is empty. */
const setSection = (sections, name, text) => {
  if (text) sections[name] = text;
  else delete sections[name];
};

/**
 * hobkin's part of the main agent's system prompt: `sections` (its directions, memory and the rest) and the persona. Where
 * Pi gives its prompt's sections (`systemPromptOptions.sections`, Pi 1.6), they go in two of their own, `hobkin_context`
 * and `hobkin_persona`, and nothing is returned: Pi sends a section that changed as a short system message after what the
 * model already has, so the cached start of the conversation stays. A prompt returned whole replaces Pi's own, and any
 * change in it sends the whole conversation uncached. A Pi that gives no sections gets the prompt whole, as before.
 */
export function applyHobkinSections(event, sections, persona) {
  const prompt = event.systemPromptOptions?.sections;
  if (!prompt || typeof prompt !== 'object') {
    return { systemPrompt: composePersonaPrompt([event.systemPrompt, ...sections].join('\n\n'), persona) };
  }
  const voice = personaText(persona);
  setSection(prompt, 'hobkin_context', sections.join('\n\n'));
  setSection(prompt, 'hobkin_persona', voice);
  return undefined;
}

/** Capture current context and style once per run; changes apply at the next before_agent_start. */
export const createMemoryExtension = root => pi => {
  pi.on('before_agent_start', event => {
    const persona = readPersona(root);
    const sections = [
      directionsSection(readDirections(root)),
      memorySection(readMemory(root)),
      // hobkin's memories, private ones too, when there are any (057-shared-memory).
      memoryIndex(root, { private: true, maxBytes: MAIN_INDEX_BYTES, recall: 'hobkin_recall' }),
      decidedSection(readDecided(root)),
    ].filter(Boolean);
    return applyHobkinSections(event, sections, persona);
  });
};
