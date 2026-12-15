import { isAbsolute, normalize } from 'node:path';

export const AGY_APPROVAL_TITLE = 'pi-extended-teams:agy-approval:v1';
export const AGY_APPROVAL_ENV = 'PI_TEAMS_AGY_APPROVALS';
const nameOf = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const runOf = /^[a-zA-Z0-9-]{1,128}$/;
const unsafe = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]| {2,}/u;

function approvalTarget(value) {
  if (typeof value !== 'string' || value.length > 1400) return null;
  try {
    const item = JSON.parse(value);
    if (!item || Object.keys(item).length !== 3 || typeof item.name !== 'string' || !nameOf.test(item.name) || typeof item.runId !== 'string' || !runOf.test(item.runId) ||
        typeof item.file !== 'string' || item.file.length > 1024 || item.file.trim() !== item.file || unsafe.test(item.file) ||
        !isAbsolute(item.file) || normalize(item.file) !== item.file) return null;
    return item;
  } catch { return null; }
}

/** The dialog cannot grant anything after its exact admitted writer stops, is replaced, or its turn closes. */
export function agyApprovalRelay({ confirm, owns, send, signal }) {
  let pending;
  const revoke = (name, runId) => {
    if (pending && (name === undefined || pending.name === name && (!runId || pending.runId === runId))) pending.controller.abort();
  };
  return {
    revoke,
    receive(record) {
      if (record.method !== 'input' || record.title !== AGY_APPROVAL_TITLE) return false;
      const target = approvalTarget(record.placeholder);
      const reply = approve => send({ type: 'extension_ui_response', id: record.id, ...(approve ? { value: 'allow-once' } : { cancelled: true }) });
      if (!target || !confirm || pending || signal?.aborted || !owns(target)) { reply(false); return true; }
      const controller = new AbortController();
      const active = pending = { ...target, controller };
      const until = AbortSignal.any([controller.signal, AbortSignal.timeout(60_000), ...(signal ? [signal] : [])]);
      const decline = () => complete(false);
      const complete = approved => {
        if (pending !== active) return;
        pending = undefined;
        until.removeEventListener('abort', decline);
        reply(approved === true && !until.aborted && owns(target));
      };
      until.addEventListener('abort', decline, { once: true });
      void Promise.resolve().then(() => until.aborted ? false : confirm(target, until)).then(complete, () => complete(false));
      return true;
    },
  };
}
