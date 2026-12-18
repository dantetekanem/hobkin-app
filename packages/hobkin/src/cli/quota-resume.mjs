import { createHash, randomUUID } from 'node:crypto';
import { statSync } from 'node:fs';
import { turnRunId } from './hobkin-ids.mjs';

// A continuation is not another authorization, and never contains the original prompt, attachments or provider text.
export const QUOTA_NOTICE = 'Automatic continuation after a provider limit.';
export const QUOTA_PROMPT = `${QUOTA_NOTICE} Continue only the interrupted work in this conversation. Check the saved state and receipts first. Do not repeat completed steps or actions with an uncertain outcome. If a decision, confirmation or missing context is needed, stop and ask. This message grants no new permission.`;
const MAX_RESUMES = 3;
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function transcript(file) {
  try {
    const stat = statSync(file, { bigint: true });
    if (stat.isFile() && stat.size > 0n) return `${stat.dev}:${stat.ino}:${stat.size}:${stat.mtimeNs}`;
  } catch { /* A missing session is not permission to start a fresh conversation. */ }
  return null;
}

export function mainContext(session) {
  const last = session?.messages.at(-1);
  if (!session?.sessionId || !session.model || last?.role !== 'assistant' || last.stopReason !== 'error') return null;
  return hash([session.sessionId, session.sessionFile, session.model.provider, session.model.id, session.thinkingLevel,
    last.timestamp, last.errorMessage]);
}

function agentContext(record) {
  return hash([record.createdAt, record.cwd, record.engine, record.engineSession, record.sessionFile, record.projectSessionTurn, record.mode]);
}

function failed(run) {
  return (run?.status === 'failed' || run?.status === 'incomplete') && run.result?.status === run.status
    && !run.userStop && !run.mainStop && !run.result.noModel && !!run.result.quota;
}

/** Store the ticket with the owner, in the same transaction that makes the failed turn visible. */
export function armQuota(owner, run, main = null) {
  if (!failed(run)) return;
  const { resetAt } = run.result.quota;
  const deadline = Number.isSafeInteger(resetAt) && resetAt > 0 && resetAt <= 8640000000000000 ? resetAt : null;
  const attempt = run.quotaAttempt ?? 0;
  const conversation = main ? 'main' : owner.id;
  const session = main ? run.sessionId : run.result.sessionId;
  const context = main ? mainContext(main) : agentContext(owner);
  const stamp = transcript(owner.sessionFile);
  const model = run.result.model ?? run.model;
  const native = run.harness === 'claude' || run.harness === 'antigravity';
  const slug = native && typeof model === 'string' ? model.split('/')[1] : null;
  const unsafe = !session || !context || !stamp || run.result.quota.unsafe || run.result.ownedCleanupConfirmed === false || run.subagentCompute
    || (main ? owner.sessionId !== session || `${main.model?.provider}/${main.model?.id}` !== run.model
      : owner.compute || owner.workspaceGrant || owner.engineSession !== session || run.hobkin.turn !== owner.turns
        || run.cwd !== owner.cwd || run.harness !== (owner.engine.kind === 'tier' ? 'pi' : owner.engine.kind)
        || (native ? !slug || slug === 'default' || !/^[a-z0-9][a-z0-9._-]{0,127}$/i.test(slug)
          || model !== `${run.harness === 'claude' ? 'claude-code' : 'antigravity'}/${slug}` : !model?.includes('/')));
  owner.quotaWait = {
    id: randomUUID(), conversation, run: run.id, resetAt: deadline,
    status: attempt >= MAX_RESUMES ? 'exhausted' : !deadline ? 'unknown' : unsafe ? 'unsafe' : 'waiting',
    attempt, context, stamp, session, model, slug, effort: run.requestedEffort ?? run.effort,
  };
}

export function pruneAgentQuota(record) {
  const wait = record.quotaWait;
  if (wait && (record.state !== 'waiting' || record.run || wait.run !== turnRunId(record.id, record.turns)
    || record.last?.status !== 'failed' || agentContext(record) !== wait.context)) delete record.quotaWait;
}

export function quotaWaits(state) {
  return [state.main, ...Object.values(state.hobkins ?? {})].flatMap(owner => owner?.quotaWait ? [owner.quotaWait] : []);
}

export function quotaView(state, blocked) {
  return quotaWaits(state).map(({ id, conversation, run, resetAt, status }) => ({
    id, conversation, run, resetAt, status: status === 'waiting' && blocked.has(id) ? 'blocked' : status,
  }));
}

/** Under the runtime's serialized document commit. Never re-arm a claim after ambiguous process loss. */
export function claimQuota(state, ticket, now, available, main = null) {
  const owner = main ? state.main : state.hobkins?.[ticket.conversation];
  const wait = owner?.quotaWait;
  if (!wait || wait.id !== ticket.id || wait.status !== 'waiting' || !wait.resetAt || now < wait.resetAt) return false;
  const source = state.runs[wait.run];
  if (!failed(source) || source.quotaAttempt !== undefined && source.quotaAttempt !== wait.attempt
    || (main ? source.sessionId !== owner.sessionId : owner.state !== 'waiting' || owner.run || owner.last?.status !== 'failed'
      || owner.compute || owner.workspaceGrant || wait.run !== turnRunId(owner.id, owner.turns))) {
    delete owner.quotaWait;
    return false;
  }
  if (!available() || Object.values(state.hobkinMail ?? {}).some(item => item.to === wait.conversation)) return false;
  if (!sameQuotaContext(wait, owner, main)) {
    wait.status = 'unsafe';
    return false;
  }
  delete owner.quotaWait;
  return true;
}

export function sameQuotaContext(wait, owner, main = null) {
  return wait.context === (main ? mainContext(main) : agentContext(owner)) && wait.stamp === transcript(owner.sessionFile);
}
