import { chatTurnJobId } from '../pool/placement.mjs';
import { fingerprint } from '../pool/profile-wire.mjs';
import { UUID } from '../pool/protocol.mjs';
import { checkReceipt, deliver } from './delivery.mjs';
import { macAt, reserveMac, targetOfMac } from './registry.mjs';
import { safeSourceBytes } from './source.mjs';
import { sendMac } from './ssh.mjs';

export const MAC_CHILD_MODEL = 'gemini-4-neon-high';
const EFFORT = 'default';
const MOST_BRIEF_BYTES = 8192;
// Stay within the owned tree's 8000-character limit, including the pointer to the full report.
const MOST_RESULT_CHARS = 7900;

const ended = (closedStatus, message) => Object.assign(Error(message), { closedStatus });
const unconfirmed = () => Object.assign(Error('The native Mac outcome is unconfirmed. Nothing was relaunched.'), { cleanupUnknown: true });

function checkBrief(brief) {
  if (typeof brief !== 'string' || !brief.trim() || brief.includes('\0') || Buffer.byteLength(brief) > MOST_BRIEF_BYTES
    || brief.trimStart().startsWith('/') || !safeSourceBytes(Buffer.from(brief))) {
    throw Error('The Mac helper needs a short, ordinary task without commands or credentials.');
  }
}

/** The host's measured facts and the local folder first, so a shortened join still carries them. The Mac's own words follow. */
function readable({ text, nativeMac: { folder } }) {
  const body = text.slice(0, -`\n\n${folder}`.length), split = body.lastIndexOf('\n\n');
  const report = `${body.slice(split + 2)}\nDownloads: ${folder}\n\nReport from the Mac:\n${body.slice(0, split)}`;
  if (report.length <= MOST_RESULT_CHARS) return report;
  const more = '\n\n[Shortened. The full report is in receipt.json in that folder.]';
  return report.slice(0, MOST_RESULT_CHARS - more.length).toWellFormed() + more;
}

/**
 * One-shot helpers on the native Mac captured when the parent was admitted. `withParent` runs a synchronous function on
 * the runtime's serialized line while the parent still holds that authority. A lost connection is never retried or replaced.
 */
export function createMacChildAdapter({ root, home, runId, target, withParent }, { transport = sendMac } = {}) {
  const machine = Object.freeze(targetOfMac(target)), started = new Set();
  return { start(identity, brief, live) {
    const { id } = identity, controller = new AbortController(), { signal } = controller;
    const remote = { jobId: chatTurnJobId(id, 1), machine: machine.name, workerId: machine.workerId, sessionId: null, model: MAC_CHILD_MODEL };
    const settled = Promise.withResolvers();
    let sent = false, closed = false, receipt = false;
    // What the Mac confirmed about its own process. Known before delivery, so a stop never waits for the local files.
    const settle = value => { receipt = value; settled.resolve(); };
    function current() {
      const mac = !signal.aborted && live() === true && macAt(root, machine);
      if (!mac) throw Error('The Mac helper is no longer authorized.');
      return mac;
    }

    async function exchange(mac) {
      const request = { v: 1, key: fingerprint(['native-mac-child', runId, id, machine, brief]), thread: id, turn: 1, revision: null, macHome: true,
        op: 'start', relativeCwd: '.', model: MAC_CHILD_MODEL, effort: EFFORT, text: brief, sessionId: null };
      let reply;
      try {
        reply = await transport(mac, send => withParent(() => {
          // A fence that opens late, or twice, must not submit this task.
          if (closed || sent) throw Error('The Mac transfer already ended.');
          current();
          sent = true;
          send(request);
        }), signal);
        if (sent) checkReceipt(request, reply);
      } catch {
        if (sent) throw unconfirmed();
      } finally { closed = true; }
      if (!sent) throw ended(signal.aborted ? 'cancelled' : 'failed', 'Could not reach or verify the selected Mac. No local fallback.');
      if (reply.status === 'stopped') {
        const status = signal.aborted ? 'cancelled' : 'failed';
        settle({ closedStatus: status });
        throw ended(status, 'The Mac stopped before completing the task.');
      }
      if (reply.status === 'failed' && reply.code !== 'cleanup') {
        remote.problem = ['busy', 'timeout', 'unavailable', 'invalid-result', 'output-limit'].includes(reply.code) ? reply.code : 'failed';
        settle({ closedStatus: 'failed' });
        throw ended('failed', 'The Mac could not complete the task.');
      }
      if (reply.status !== 'ok') throw unconfirmed();
      settle({ closedStatus: 'completed' });
      return { ...request, projection: null, reply };
    }

    async function publish({ reply, ...request }) {
      let opened = false;
      try {
        const delivered = await withParent(() => {
          if (opened) throw Error('This result was already delivered.');
          const mac = current();
          opened = true;
          const result = deliver(home, mac, request, reply);
          // Named as soon as it exists: a store that then fails to commit must not hide the files.
          const { folder, durationMs, usage } = result.nativeMac;
          Object.assign(remote, { sessionId: result.sessionId, folder, durationMs, usage });
          return result;
        });
        return readable(delivered);
      } catch {
        // The keyed receipt already proves that the remote process ended.
        if (!signal.aborted) settle({ closedStatus: 'failed' });
        throw ended(receipt.closedStatus, 'The Mac finished, but its delivery was not confirmed.');
      }
    }

    const result = (async () => {
      let release;
      try {
        if (typeof runId !== 'string' || !runId || !UUID.test(id) || identity.depth !== 1 || identity.parentId !== runId || identity.rootId !== runId
          || identity.allowHelpers !== false || started.has(id)) throw Error('Inactive Mac helper grant.');
        checkBrief(brief);
        started.add(id);
        const mac = await withParent(current);
        try { release = reserveMac(mac.pairingId); }
        catch (error) { remote.problem = 'busy'; throw error; }
        return await publish(await exchange(mac));
      } catch (error) {
        if (!signal.aborted) remote.problem ??= error.cleanupUnknown ? 'unconfirmed' : sent ? 'failed' : 'unavailable';
        if (error.closedStatus || error.cleanupUnknown) throw error;
        throw ended(signal.aborted ? 'cancelled' : 'failed', error.message);
      } finally {
        release?.();
        settled.resolve();
      }
    })();

    async function stop() {
      controller.abort();
      // The abort closes the write fence at once. After a write only the Mac's receipt, within the transport's limit, confirms the end.
      if (!sent) return true;
      await settled.promise;
      return receipt;
    }
    return { result, cancel: stop, force: stop,
      snapshot: () => ({ remote: structuredClone(remote), usage: null, lastActivityAt: null, performance: null }) };
  } };
}
