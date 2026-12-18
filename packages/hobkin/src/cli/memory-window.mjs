import { addMemory, changeMemory, forgetMemory, isMemoryRefusal, memoryNameFrom, readMemories, recallMemories, undoMemoryChange } from './memories.mjs';
import { memoryListSnapshot } from './memory.mjs';
import { changeNativeMemoryNow } from './memory-now-controls.mjs';

/**
 * What the app's host calls for the window's Memory page (057-shared-memory), one function a command: `memory.list`,
 * `memory.save`, `memory.forget`, `memory.undo` and `memory.now.change`, in the shapes of the app's
 * `shared/protocol/memory.ts`. Every change is the user's, from the window. A refusal answers in hobkin's plain words;
 * anything else thrown is a failure.
 */

const BY_USER = { kind: 'user' };
const FROM_WINDOW = { kind: 'window' };
const message = error => (error instanceof Error ? error.message : String(error));

function refusedAs(error, wrap) {
  if (isMemoryRefusal(error)) return wrap(message(error));
  throw error;
}

function nowList(root) {
  try {
    const { items, version } = memoryListSnapshot(root);
    return { now: items, nowVersion: version };
  } catch {
    // A list that is not a bounded file is shown as none, and no change is offered on it.
    return { now: [] };
  }
}

const MEMORY_NAME = /^[a-z0-9][a-z0-9-]{1,59}$/;

/** One memory by exact name (including private), read directly without scanning the whole folder, or null when absent. */
export function memoryReadOne(root, name, { now = Date.now() } = {}) {
  if (typeof name !== 'string' || !MEMORY_NAME.test(name)) return null;
  return recallMemories(root, { name }, { private: true, now })[0] ?? null;
}

/** Current fingerprint of the right-now list alone, without scanning memory files, or undefined when unavailable. */
export function memoryNowVersion(root) {
  try {
    return memoryListSnapshot(root).version;
  } catch {
    return undefined;
  }
}

/** `memory.list`: every memory, private ones too, with its version; the right-now list and its version; the files that are not memories. */
export function memoryList(root, { now = Date.now() } = {}) {
  const { memories, unreadable, folderUnreadable } = readMemories(root, { private: true, now });
  // A folder that is there and cannot be read lists none, and the page says why rather than show an empty list as real.
  const unavailable = folderUnreadable ? { unavailable: FOLDER_UNREADABLE } : {};
  return { memories, ...nowList(root), unreadable, ...unavailable };
}

const FOLDER_UNREADABLE = "hobkin could not read its memories folder, so none can be shown. Check that the memories folder in hobkin's data folder is yours and not locked.";

/**
 * `memory.save`: with no `version` it adds a memory, named from its description when it has no name; with one it
 * changes the memory of that `name` to what the form holds, so a field left out is cleared. A version that is not the
 * file's now is refused.
 */
export function memorySave(root, save = {}, { now = Date.now() } = {}) {
  const fields = {
    description: save.description,
    text: save.text ?? '',
    kind: save.kind,
    until: save.until || null,
    private: save.private === true,
  };
  try {
    if (save.version === undefined) {
      const name = save.name || memoryNameFrom(root, save.description);
      const { memory, change } = addMemory(root, { ...fields, name }, { by: BY_USER, source: FROM_WINDOW, now });
      return { saved: true, memory, change };
    }
    if (typeof save.name !== 'string' || !save.name) return { saved: false, message: 'Say which memory to change: a change needs its name and version.' };
    // Any save by the user keeps a memory another session handed over, so every agent reads it from then on.
    const { memory, change } = changeMemory(root, save.name, fields, { by: BY_USER, now, version: save.version, keep: true });
    return { saved: true, memory, change };
  } catch (error) {
    return refusedAs(error, words => ({ saved: false, message: words }));
  }
}

/** `memory.forget`: moves it aside for 30 days and answers the change's id, which `memory.undo` takes. */
export function memoryForget(root, { name, version } = {}, { now = Date.now() } = {}) {
  try {
    return { forgot: true, change: forgetMemory(root, name, { by: BY_USER, now, version }).change };
  } catch (error) {
    return refusedAs(error, words => ({ forgot: false, message: words }));
  }
}

/** `memory.undo`: takes back one change by its id, from a save, a forget or a chat line. */
export function memoryUndo(root, { change } = {}, { now = Date.now() } = {}) {
  try {
    undoMemoryChange(root, change, { by: BY_USER, now });
    return { ok: true };
  } catch (error) {
    return refusedAs(error, reason => ({ ok: false, reason }));
  }
}

/**
 * `memory.now.change`: one change to the right-now list by the main chat's own rules for it, refused when the list
 * changed since `version`. It answers the list after it and its new version.
 */
export function memoryNowChange(root, request = {}) {
  return changeNativeMemoryNow(root, request);
}
