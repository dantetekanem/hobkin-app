import { homedir } from 'node:os';
import { isTurnRunId, turnRunId } from '../hobkin-ids.mjs';
import { createMacChildAdapter, MAC_CHILD_MODEL } from './child.mjs';
import { macDelegationId, macTargets, targetOfMac } from './registry.mjs';

// A local, user-started Pi turn can ask for a specific opted-in Mac. Neither the model nor the
// worker supplies the routing, session, parent identity or permission. No project grant is inherited.
export function createMacDelegation(root, canSend, { home = homedir(), adapter = createMacChildAdapter } = {}) {
  function grants() {
    if (canSend() !== true) return [];
    try {
      return macTargets(root).flatMap(mac => {
        const id = macDelegationId(root, mac);
        return id ? [{ target: targetOfMac(mac), id }] : [];
      });
    } catch { return []; } // A damaged or missing registration must not disable local chat.
  }

  function bind(runtime, runId, signal, pins, matches) {
    const active = runtime.active.get(runId);
    if (!pins.length || !active?.admitted || !signal || signal.aborted || active.controller.signal !== signal) return;
    return new Map(pins.map(({ target, id }) => {
      // On the same serialized line as Stop: perform the write/delivery itself inside the check, not after an await.
      const withParent = use => runtime.change(doc => {
        const run = doc.runs[runId];
        if (runtime.directory !== root || runtime.closing || runtime.fault || canSend() !== true
          || runtime.active.get(runId) !== active || !active.admitted || active.finished || active.turnEnded
          || active.cancelling || active.forceRequested || active.transportClosed || active.controller.signal !== signal || signal.aborted
          || run?.status !== 'running' || run.id !== runId || run.harness !== 'pi' || run.quotaAttempt || run.userStop || run.mainStop
          || !matches(doc, run) || macDelegationId(root, target) !== id) throw Error('The Mac grant or parent turn has ended.');
        return use();
      });
      return [target.name, { model: MAC_CHILD_MODEL, ...adapter({ root, home, runId, target, withParent }) }];
    }));
  }

  return {
    // A warm process needs the same extension arguments to be reusable, but gets no scope or authority.
    available: () => grants().length > 0,
    forMain(runtime, turn, signal) {
      return bind(runtime, turn.id, signal, grants(), (doc, run) =>
        run.kind === 'main' && !run.parentRunId && runtime.mainTurn === turn && runtime.main === turn.session
        && !runtime.resetting && !turn.stopping && turn.preflight === true && turn.session.sessionId === turn.sessionId
        && doc.main?.sessionId === turn.sessionId && run.sessionId === turn.sessionId);
    },
    async forTurn(runtime, runId, request) {
      if (!isTurnRunId(runId) || request.purpose !== 'durable' || request.harness !== 'pi' || request.warm || request.waits) return;
      const active = runtime.active.get(runId), tracked = active?.request;
      if (!active?.admitted || active.cancelling || tracked?.kind !== 'background' || tracked.harness !== 'pi'
        || !tracked.hobkin || tracked.id !== runId || tracked.harnessId !== request.id || tracked.hobkin.from || tracked.subagentCompute || tracked.quotaAttempt
        || active.controller.signal !== request.signal) return;
      const pins = grants();
      if (!pins.length) return;
      const { id, turn } = tracked.hobkin;
      const { sessionFile, cwd, signal, id: harnessId } = request;
      const matches = (doc, run) => {
        const parent = doc.hobkins?.[id];
        return run?.status === 'running' && run.kind === 'background' && run.harness === 'pi' && run.harnessId === harnessId && !run.quotaAttempt
          && !run.hobkin?.from && !run.subagentCompute && !run.poolChatJob && run.hobkin?.id === id && run.hobkin.turn === turn
          && runId === turnRunId(id, turn) && parent?.id === id && parent.run === runId && parent.turns === turn
          && parent.state === 'working' && !parent.compute && !parent.workspaceGrant && ['pi', 'tier'].includes(parent.engine?.kind)
          && parent.sessionFile === sessionFile && parent.cwd === cwd && run.cwd === cwd && tracked.cwd === cwd
          && runtime.active.get(runId) === active && active.request === tracked && !tracked.hobkin.from;
      };
      const doc = await runtime.document();
      if (matches(doc, doc.runs[runId])) return bind(runtime, runId, signal, pins, matches);
    },
  };
}
