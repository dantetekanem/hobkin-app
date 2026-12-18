import { closeSync, constants, fstatSync, openSync, readSync } from 'node:fs';
import { MAX_SESSION_BYTES } from './migration/ownership.mjs';

const identity = message => `${message.role}:${message.timestamp ?? message.at ?? ''}`;
const hasImages = message => Array.isArray(message.content) && message.content.some(part => part?.type === 'image');

function imageMessages(branch, visible) {
  const messages = branch.flatMap(entry => entry.type === 'message' && entry.message ? [entry.message] : []);
  const count = new Map();
  for (const message of messages) if (message.role === 'user') count.set(identity(message), (count.get(identity(message)) ?? 0) + 1);
  // Recover only the original image messages in Chat's existing bounded visible window.
  return visible(messages).filter(message => message.role === 'user' && hasImages(message) && message.timestamp != null && count.get(identity(message)) === 1);
}

/** Chat uses original image-bearing messages, not the model's edited/compacted context. */
export class ChatImages {
  originals(main, visible) {
    if (this.main !== main) {
      this.main = main;
      this.key = undefined;
      this.saved = [];
    }
    if (!main?.sessionFile || !main.sessionId) return [];
    // SDK sessions already have the selected branch. An RPC session owns its transcript in the child.
    if (main.sessionManager?.getBranch) return imageMessages(main.sessionManager.getBranch(), visible);
    let fd;
    try {
      fd = openSync(main.sessionFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const stat = fstatSync(fd);
      if (!stat.isFile() || !stat.size || stat.size > MAX_SESSION_BYTES) return [];
      const key = JSON.stringify([main.sessionId, main.sessionFile, stat.dev, stat.ino, stat.size, stat.mtimeMs, stat.ctimeMs]);
      if (this.key === key) return this.saved;
      const bytes = Buffer.allocUnsafe(stat.size);
      let offset = 0;
      while (offset < bytes.length) {
        const count = readSync(fd, bytes, offset, bytes.length - offset, offset);
        if (!count) return [];
        offset += count;
      }
      const after = fstatSync(fd);
      if (after.size !== stat.size || after.mtimeMs !== stat.mtimeMs || after.ctimeMs !== stat.ctimeMs) return [];
      // A JSON string equal to "image" must be literal or contain a Unicode escape. Only skip definite misses.
      if (!bytes.includes('"image"') && !bytes.includes('\\u')) {
        this.saved = [];
        this.key = key;
        return this.saved;
      }
      const [header, ...lines] = bytes.toString('utf8').split('\n');
      const session = JSON.parse(header);
      if (session.type !== 'session' || session.id !== main.sessionId) return [];
      const entries = new Map();
      let leaf;
      for (const [index, line] of lines.entries()) {
        if (!line.trim()) continue;
        let entry;
        try { entry = JSON.parse(line); } catch {
          // Only a torn final write is recoverable; a malformed middle entry could change the branch.
          if (index === lines.length - 1) break;
          return [];
        }
        if (typeof entry.id !== 'string' || entries.has(entry.id)) return [];
        entries.set(entry.id, entry);
        leaf = entry;
      }
      const branch = [];
      while (leaf) {
        branch.push(leaf);
        entries.delete(leaf.id);
        if (leaf.parentId == null) break;
        leaf = entries.get(leaf.parentId);
        if (!leaf) return [];
      }
      // Do not keep tool outputs or unrelated image bytes in this cache.
      this.saved = imageMessages(branch.reverse(), visible);
      this.key = key;
      return this.saved;
    } catch {
      // An incomplete transcript write or unavailable saved session cannot stop Chat.
      return [];
    } finally {
      if (fd !== undefined) closeSync(fd);
    }
  }

  restore(main, messages, visible) {
    const originals = this.originals(main, visible);
    const restored = [...messages];
    if (!originals.length) return restored;
    const indicesById = new Map();
    const rebuildIndex = () => {
      indicesById.clear();
      for (let i = 0; i < restored.length; i += 1) {
        const key = identity(restored[i]);
        let list = indicesById.get(key);
        if (!list) {
          list = [];
          indicesById.set(key, list);
        }
        list.push(i);
      }
    };
    rebuildIndex();
    for (const original of originals) {
      const key = identity(original);
      const matches = indicesById.get(key);
      if (matches?.length === 1) {
        restored[matches[0]] = original;
      } else if (!matches?.length) {
        // A model compaction or an omission may have removed the whole message from its context.
        const next = restored.findIndex(message => Number(message.timestamp ?? message.at) > Number(original.timestamp));
        restored.splice(next < 0 ? restored.length : next, 0, original);
        rebuildIndex();
      }
    }
    return restored;
  }
}
