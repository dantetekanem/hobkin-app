import { existsSync, readFileSync } from 'node:fs';
import { turnRunId, turnSchedule } from './hobkin-ids.mjs';
import { writePrivate } from './pool/jobs.mjs';
import { fingerprint } from './pool/profile-wire.mjs';
import { REVISION, SHA256, UUID } from './pool/protocol.mjs';

export function autoIntent({ requestId, text, allowExternal }) {
  if (typeof requestId !== 'string' || !UUID.test(requestId) || typeof allowExternal !== 'boolean') throw Error('Auto needs a request ID and an explicit external compute choice.');
  return { requestId, intent: fingerprint([text, allowExternal]) };
}

// Search ended conversations too. Retries always identify turn one, not the chat's current run.
export function autoReceipt(records, { requestId, intent, fingerprint: route }) {
  const record = Object.values(records ?? {}).find(record => record.autoTurn?.requestId === requestId);
  if (!record) return null;
  if (record.autoTurn.intent !== intent || (route !== undefined && record.autoTurn.fingerprint !== route)) throw Error('This request ID already owns a different message, permission or route. Nothing was started.');
  return { id: record.id, run: turnRunId(record.id, 1) };
}

const fields = new Set(['requestId', 'text', 'allowExternal', 'cwd', 'engine', 'machine', 'workspace', 'expectedRevision', 'answer']);

export function autoRoute(args, engine) {
  const { cwd, machine, workspace, expectedRevision, answer } = args;
  if (!Object.keys(args).every(key => fields.has(key)) || engine.kind !== 'tier') throw Error('Auto starts one tier-bound conversation, without extra launch grants.');
  if (answer !== undefined && (machine || engine.tier !== 'fast')) throw Error('Only Fast can answer directly, on this Mac.');
  if (machine || workspace) {
    if (args.allowExternal !== true || !machine || !workspace || !SHA256.test(machine.endpointId ?? '')) throw Error('Auto needs permission and an exact worker endpoint and workspace.');
    if (!['empty', 'existing', 'project'].includes(workspace.source)) throw Error('Choose a supported workspace source.');
    if (workspace.source !== 'empty' && (typeof expectedRevision !== 'string' || !REVISION.test(expectedRevision))) throw Error('The original full project revision is required.');
  }
  if ((!workspace || workspace.source === 'empty') && expectedRevision != null) throw Error('This route takes no project revision.');
  const target = machine && { name: machine.name, workerId: machine.workerId, pairingId: machine.pairingId, pairedAt: machine.pairedAt, endpointId: machine.endpointId };
  return { ...autoIntent(args), fingerprint: fingerprint([cwd, engine, target, workspace, expectedRevision, answer]) };
}

export function checkAutoProject(compute, { cwd, expectedRevision }) {
  if (compute.workspace.source !== 'empty' && (compute.project !== cwd || compute.revision !== expectedRevision)) throw Error('The selected project or its displayed revision changed. Nothing was sent.');
}

// No classifier prompt, scratch session, tools or hidden reasoning belongs to the durable chat.
// The store commits the completed run and its recoverable Pi transcript before publishing the session file.
export function recordAutoAnswer(state, record, asked, answer, binding, at, SessionManager) {
  const session = SessionManager.inMemory(record.cwd);
  const timestamp = Date.parse(at);
  session.appendMessage({ role: 'user', content: asked, timestamp });
  const [provider, ...model] = (binding.model ?? 'hobkin/auto-answer').split('/');
  // Pi requires numeric usage on every assistant message. Importing the text itself consumes no tokens.
  const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };
  session.appendMessage({ role: 'assistant', content: [{ type: 'text', text: answer }], provider, model: model.join('/'), api: 'hobkin-auto-answer', usage, stopReason: 'stop', timestamp });
  record.autoTurn.session = [session.getHeader(), ...session.getEntries()].map(entry => JSON.stringify(entry)).join('\n') + '\n';
  const run = { id: record.run, kind: 'background', scheduleId: turnSchedule(record.id), title: record.title, cwd: record.cwd, ...binding,
    hobkin: { id: record.id, turn: 1, asked }, status: 'completed', result: { status: 'completed', text: answer, cost: null }, startedAt: at, finishedAt: at, cost: null };
  state.runs[run.id] = run;
  return run;
}

export function materializeAutoSession(record) {
  const seed = record?.autoTurn?.session;
  if (!seed) return;
  if (!existsSync(record.sessionFile)) writePrivate(record.sessionFile, seed);
  else if (!readFileSync(record.sessionFile, 'utf8').startsWith(seed)) throw Error('The saved conversation no longer has its original Fast answer.');
  delete record.autoTurn.session;
}
