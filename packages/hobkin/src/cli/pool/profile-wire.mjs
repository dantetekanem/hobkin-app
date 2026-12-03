import { createHmac } from 'node:crypto';
import { newId, sameDigest, sha256 } from './protocol.mjs';
export { CHAT, WORKSPACE_CHAT, TEST_CHAT, isChatKind, validWorkspaceName, CHILD, PACKET, CAPABILITIES, validProfile, validModel, safeRelative } from './protocol.mjs';

const sorted = (_, value) => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, value[key]])) : value;
const canonical = value => JSON.stringify(value, sorted);
export const fingerprint = value => sha256(canonical(value));
// Domain-separated MACs bind a response to its exact request (including a fresh nonce). A protected call never sends the pairing credential itself.
const sign = (key, purpose, value) => createHmac('sha256', key).update(`${purpose}\n${canonical(value)}`).digest('hex');
export const projectIdentity = (key, project) => sign(key, 'project', project);
export const pairingGeneration = key => sign(key, 'pairing', '');

export function signRequest(key, body) {
  const request = { v: 1, ...body, nonce: newId() };
  return { ...request, mac: sign(key, 'request', request) };
}
export function authenticatedRequest(key, { mac, ...request }) {
  return sameDigest(mac, sign(key, 'request', request));
}
export const signReply = (key, request, { v, ...body }) => ({ ...body, mac: sign(key, 'reply', [request.mac, body]) });
export function authenticatedReply(key, request, { mac, worker, v, ...body }) {
  return worker?.id === request.workerId && sameDigest(mac, sign(key, 'reply', [request.mac, body]));
}

export function wireJob(job, brief) {
  // Neither the caller record nor a Mac path, instruction set, environment or session ever crosses this boundary.
  return { id: job.id, title: job.profile.kind, tools: job.tools, revision: job.revision, model: job.model, effort: job.effort,
    profile: job.profile, projectId: job.projectId, brief };
}
