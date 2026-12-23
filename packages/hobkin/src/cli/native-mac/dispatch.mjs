import { resolveRevision } from '../pool/source.mjs';
import { checkMacGrant, checkMacTurn } from './grant.mjs';
import { reserveMac } from './registry.mjs';
import { sendMac } from './ssh.mjs';

const failed = error => ({ status: 'failed', error, cost: null });
const stopped = { status: 'interrupted', cost: null };
const unknown = 'The native Mac outcome is unconfirmed. Nothing was relaunched or applied here.';

// Each admitted turn holds at most one SSH transport. A reopened submitted turn can only read its receipt.
export async function dispatchMac(owner, record, run, controller, transport = sendMac) {
  const { runtime, root } = owner;
  const { compute } = record;
  const { thread, revision, relativeCwd, binding, macHome } = compute;
  const { signal } = controller;
  const grant = () => !owner.runner.stopped && !runtime.closing && !runtime.fault && owner.canDispatchWindowGrant?.() === true;
  const submitted = Boolean(run.poolChatSubmitted);
  let sending = false;
  let release;
  function current(state) {
    const agent = state.hobkins[record.id], active = state.runs[run.id];
    checkMacTurn(agent, active, run.macTurn);
    if (!grant()) throw Error('The window owner changed.');
    checkMacGrant(root, agent);
    return active;
  }
  const key = { v: 1, key: run.macTurn, thread, turn: record.turns, revision, ...(macHome ? { macHome: true } : {}) };
  try {
    checkMacTurn(record, run, key.key);
    if (!submitted && run.poolChatStopping) return stopped;
    const mac = checkMacGrant(root, record);
    release = reserveMac(mac.pairingId);
    const { deliver, checkReceipt } = await import('./delivery.mjs');
    const source = !macHome && !submitted && key.turn === 1
      ? await (await import('./source.mjs')).captureSource(compute.project, revision) : undefined;
    const request = { ...key, op: 'start', relativeCwd, ...(source ? { source } : {}), model: binding.model, effort: binding.effort,
      text: run.hobkin.asked, sessionId: record.engineSession };
    if (!submitted) {
      const claimed = await runtime.change(state => {
        const active = current(state);
        if (active.poolChatStopping) return false;
        if (active.poolChatSubmitted || signal.aborted) throw Error();
        // Retain just the manifest identity, not the project contents, across turns and restarts.
        if (source) state.hobkins[record.id].macProjection = { sha256: source.sha256, omitted: source.omitted };
        active.poolChatSubmitted = true;
        return true;
      });
      if (!claimed) return stopped;
    }
    // Commit the submission fence *before* touching the network. Authorize transfer synchronously
    // inside the same serialized store line as Stop, after the actual SSH peer has identified itself.
    const reply = await transport(mac, send => runtime.change(state => {
      const active = current(state);
      if (!active.poolChatSubmitted || signal.aborted || (!submitted && active.poolChatStopping)) throw Error();
      if (source && resolveRevision(compute.project, 'HEAD') !== revision) throw Error();
      sending = true;
      send(submitted ? { ...key, op: 'receipt' } : request);
    }), signal);
    if (!sending) return failed(unknown);
    checkReceipt(key, reply);
    const { stopping, projection } = await runtime.change(state => {
      const active = current(state);
      if (!active.poolChatSubmitted) throw Error();
      active.macSettling = true;
      // The store's draft expires at commit. Copy the two manifest fields while the transaction is open.
      return { stopping: Boolean(active.poolChatStopping), projection: macHome ? null : { ...state.hobkins[record.id].macProjection } };
    });
    if (reply.status === 'stopped') return stopping ? stopped : failed('The Mac stopped before completing the assignment.');
    if (reply.status === 'failed' && reply.code === 'cleanup') return failed('The agent exited but process cleanup on the Mac is unconfirmed.');
    if (stopping) return failed('The Mac finished before cancellation could be confirmed. No files were published.');
    if (reply.status === 'failed') {
      const phase = ['preparation', 'execution', 'collection'].includes(reply.phase) ? reply.phase : 'execution';
      const reason = ['timeout', 'invalid-request', 'invalid-result', 'output-limit', 'unavailable'].includes(reply.code) ? ' (' + reply.code + ')' : '';
      return failed(`Native Mac ${phase} failed${reason}. No changes applied here.`);
    }
    return deliver(owner.home, mac, { ...request, projection }, reply);
  } catch {
    if (!submitted && !sending && signal.aborted && !owner.runner.stopped) return stopped;
    if (submitted || sending) return failed(unknown);
    return failed(macHome ? 'Could not reach or verify the selected Mac. No local fallback.'
      : 'Could not prepare or reach the selected Mac. Check the pairing and project revision. No local fallback.');
  } finally { release?.(); }
}
