import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { deepFreeze, readVersioned } from './file-version.mjs';

export const DISMISSALS_FILE = 'action-item-dismissals.jsonl';
const pathOf = root => join(root, 'runtime', DISMISSALS_FILE);
const cached = new Map();

const reasons = {
  handler: 'No action handler was available; nothing was attempted.',
  target: 'The action target was no longer available; nothing was carried out.',
};

function readFoldedState(root) {
  const file = pathOf(root);
  return readVersioned(cached, file, () => {
    const empty = { hiddenList: [], restorableList: [], selectedMap: new Map(), incompleteNotices: [] };
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch (error) {
      if (error.code === 'ENOENT') return empty;
      throw error;
    }
    const hidden = new Set();
    const selectedIds = new Set();
    const selectedMap = new Map();
    for (const line of text.split('\n')) {
      if (!line) continue;
      let receipt;
      try {
        receipt = JSON.parse(line);
      } catch {
        // A torn append cannot invalidate the other receipts.
        continue;
      }
      if (receipt?.selection) {
        const { selection } = receipt;
        selectedIds.add(selection.id);
        hidden.add(selection.id);
        selectedMap.set(selection.id, { ...selectedMap.get(selection.id), ...selection });
      } else if (Array.isArray(receipt?.ids)) {
        for (const id of receipt.ids) hidden.add(id);
      } else if (Array.isArray(receipt?.restoreIds)) {
        for (const id of receipt.restoreIds) {
          if (!selectedIds.has(id)) hidden.delete(id);
        }
      }
    }
    const hiddenList = [...hidden];
    const restorableList = hiddenList.filter(id => !selectedIds.has(id));
    const incompleteNotices = [];
    for (const selection of selectedMap.values()) {
      deepFreeze(selection);
      if (selection.outcome !== 'completed') {
        const { id, title, choice, at, outcome } = selection;
        incompleteNotices.push({
          selectionId: id,
          notice: {
            id: `notice:action-answer:${id}`,
            role: 'notice',
            tone: 'blocked',
            content: `Action item “${title}” — you chose “${choice}”. ${reasons[outcome] ?? 'The action did not confirm completion; its outcome is unknown.'} The choice was saved and the card was removed. Nothing was retried.`,
            at,
          },
        });
      }
    }
    return { hiddenList, restorableList, selectedMap, incompleteNotices };
  }, 16);
}

export const readDismissedActionIds = root => [...readFoldedState(root).hiddenList];

export const readRestorableDismissedActionIds = root => [...readFoldedState(root).restorableList];

function appendReceipt(root, receipt) {
  const file = pathOf(root);
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  appendFileSync(file, `\n${JSON.stringify(receipt)}\n`, { mode: 0o600 });
}

export function recordActionDismissals(root, ids, now) {
  if (!ids.length) return;
  appendReceipt(root, { at: new Date(now).toISOString(), disposition: 'dismissed at user request', ids });
}

export function recordActionRestorations(root, ids, now) {
  if (!ids.length) return;
  appendReceipt(root, { at: new Date(now).toISOString(), disposition: 'restored at user request', restoreIds: ids });
}

export const actionSelection = (root, id) => {
  const entry = readFoldedState(root).selectedMap.get(id);
  return entry ? { ...entry } : undefined;
};

// Save the choice before dispatch. An interrupted attempt becomes an unknown outcome, never a retry.
export function beginActionSelection(root, { id, title, choice }, now) {
  appendReceipt(root, { selection: { id, title, choice, at: new Date(now).toISOString() } });
}

export function finishActionSelection(root, id, outcome, delivery) {
  appendReceipt(root, { selection: { id, outcome, ...(delivery ? { delivery } : {}) } });
}

/** Main's accepted message/run ID is distinct from actual execution; a queued receipt must remain queued. */
export function acceptedActionDelivery(accepted) {
  if (!accepted || typeof accepted.id !== 'string' || !accepted.id || (accepted.queued !== undefined && typeof accepted.queued !== 'boolean')) throw Error('No verified recipient receipt.');
  return { recipient: 'main', message: accepted.id, status: accepted.queued ? 'queued' : 'accepted' };
}

export function actionSelectionNotices(root, active = new Set()) {
  const { incompleteNotices } = readFoldedState(root);
  if (!incompleteNotices.length) return [];
  return active.size
    ? incompleteNotices.filter(({ selectionId }) => !active.has(selectionId)).map(({ notice }) => ({ ...notice }))
    : incompleteNotices.map(({ notice }) => ({ ...notice }));
}
