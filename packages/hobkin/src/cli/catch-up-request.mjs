import { lstatSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { atomicJson } from './config.mjs';
import { liveHomeLock } from './home-lock.mjs';
import { resolveDataRoot } from './migration/admission.mjs';
import { readLocalReportInventory } from './view.mjs';

export const askedPath = home => join(home, 'runtime', 'catch-up-asked.json');
export const statusPath = home => join(home, 'runtime', 'catch-up-request.json');
export function readRequestFile(path) {
  try {
    const stat = lstatSync(path, { throwIfNoEntry:false });
    if (!stat?.isFile() || stat.size > 4096) return null;
    const value = JSON.parse(readFileSync(path, 'utf8'));
    return value?.version === 1 && typeof value.at === 'string' && Number.isFinite(Date.parse(value.at)) ? value : null;
  } catch { return null; }
}
export function saveRequestStatus(home, request, state, extra = {}) {
  // A status receipt must not prevent the pre-existing one-shot request from running.
  if (request) try { atomicJson(statusPath(home), { version:1, at:request.at, requestId:request.requestId ?? null, state, ...extra }); } catch { /* No retained evidence for the transition. */ }
}
export function catchUpRequestStatus(root) {
  const home = resolveDataRoot(root);
  const pending = readRequestFile(askedPath(home));
  if (pending) return {state:'pending', requestedAt:pending.at, requestId:pending.requestId ?? null};
  const request = readRequestFile(statusPath(home));
  if (!request) return {state:'unavailable', reason:'No retained one-shot request evidence.'};
  const {at:requestedAt, requestId, runId} = request;
  const report = ['running','ended'].includes(request.state) && typeof runId === 'string' && readLocalReportInventory(home).find(r => r.id === runId && r.scheduleId === 'catch-up' && r.outcome === 'completed');
  if (report) return {state:'result', requestedAt, requestId, reportId:report.id, destination:{kind:'report',id:report.id}};
  if (request.state === 'running' && request.lock && request.lock === liveHomeLock(home)) return {state:'running', requestedAt, requestId};
  return {state:'unavailable', requestedAt, requestId, reason:request.reason ?? 'The requested report is not available.'};
}
