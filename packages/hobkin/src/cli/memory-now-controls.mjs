import { randomUUID } from 'node:crypto';
import { memoryListSnapshot, nativeMemoryListChange, writeMemoryListSnapshot } from './memory.mjs';

// Unlike durable memory change history, these receipts belong only to the running native host.
// A later change, even back to the same words, invalidates an earlier receipt.
const receipts = new Map();
const receiptLimit = 128;

export function changeNativeMemoryNow(root, { action, row, item, text, version, receipt } = {}) {
  try {
    const before = memoryListSnapshot(root);
    if (version !== before.version) throw Error('Nothing was changed: the list changed since you opened it. Read it again and make your change there.');
    if (action === 'undo') {
      if (row !== undefined || item !== undefined || text !== undefined) throw Error('Undo takes only its original receipt.');
      const grant = receipts.get(receipt);
      if (!grant || grant.root !== root || grant.afterVersion !== before.version) throw Error('No current Right now change matches that receipt.');
      // Consume before any write; an uncertain failure is not replayable.
      receipts.delete(receipt);
      const after = writeMemoryListSnapshot(root, before, grant.body);
      return { ok: true, now: after.items, nowVersion: after.version };
    }
    if (receipt !== undefined) throw Error('Only Undo takes a receipt.');
    const after = nativeMemoryListChange(root, before, { action, row, item, text });
    const id = `now-${randomUUID()}`;
    receipts.set(id, { root, body: before.body, afterVersion: after.version });
    if (receipts.size > receiptLimit) receipts.delete(receipts.keys().next().value);
    return { ok: true, now: after.items, nowVersion: after.version, receipt: id };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
