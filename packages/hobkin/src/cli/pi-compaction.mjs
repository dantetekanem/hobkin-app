import { readFileSync } from 'node:fs';
import { FORCE_AT_PERCENT } from './compaction.mjs';
import { readVersioned } from './file-version.mjs';

const IDLE_MS = 90_000;
const COOLDOWN_MS = 60_000;

// Pi consumes only result() for a summary. Its Codex adapter reports stream events for both
// WebSocket and SSE. Bound silence, not total generation time, and never abort the parent turn.
async function summaryResult(stream, model, context, options, { setTimer, clearTimer }) {
  const { signal, onProviderStreamEvent } = options;
  signal.throwIfAborted();
  const idle = new AbortController();
  const stopped = Promise.withResolvers();
  const abort = () => stopped.resolve();
  signal.addEventListener('abort', abort, { once: true });
  let timer = setTimer(() => {
    stopped.resolve({ stopReason: 'error', errorMessage: 'Compaction stream idle timeout', content: [] });
    idle.abort();
  }, IDLE_MS);
  try {
    const request = stream(model, context, {
      ...options, signal: AbortSignal.any([signal, idle.signal]), maxRetries: 0,
      onProviderStreamEvent(event, source) {
        // Heartbeats and repeated in-progress notices are not generated content.
        if (event?.type?.endsWith('.delta') || event?.type === 'response.output_item.done') timer?.refresh();
        return onProviderStreamEvent?.(event, source);
      },
    });
    const response = await Promise.race([stopped.promise, Promise.resolve(request).then(s => s.result())]);
    signal.throwIfAborted();
    if (response?.stopReason === 'aborted') throw Error('Compaction stream aborted.');
    if (response?.stopReason === 'stop' && !response.content?.some(block => block.type === 'text' && block.text?.trim())) {
      throw Error('Compaction returned no summary text.');
    }
    return response;
  } finally {
    clearTimer(timer);
    timer = undefined;
    signal.removeEventListener('abort', abort);
  }
}

/** One local durable RPC child, one session. Pi still prepares, summarizes and commits the checkpoint. */
export function durableCompaction(pi, { now = () => performance.now(), setTimer = setTimeout, clearTimer = clearTimeout } = {}) {
  let reason, deferUntil = 0, failedWindow;
  return {
    observe(event) {
      if (event.type === 'compaction_start') {
        reason = event.reason;
        deferUntil = 0;
      } else if (event.type === 'compaction_end') {
        reason = undefined;
        if (event.aborted || event.result) deferUntil = 0;
      } else if (event.type === 'agent_settled' || event.type === 'agent_start') {
        deferUntil = 0;
      }
    },
    shouldCompact(tokens, window, settings) {
      if (!pi.shouldCompact(tokens, window, settings)) return false;
      // A failed threshold pass resumes the tool loop. Give it a little room, never past
      // Hobkin's force level or half of Pi's reserve. Overflow and manual recovery bypass this.
      return !deferUntil || failedWindow !== window || now() >= deferUntil || tokens >= Math.ceil(window * FORCE_AT_PERCENT / 100)
        || window - tokens <= settings.reserveTokens / 2;
    },
    async compact(input, model, key, headers, instructions, signal, effort, stream, env, retry, callbacks, sessionId) {
      if (reason !== 'threshold' || model.provider !== 'openai-codex' || model.api !== 'openai-codex-responses' || !stream) {
        return pi.compact(...arguments);
      }
      // Oversized splits still take two calls. Retry only the failed call, once, using
      // Codex's HTTP transport rather than reopening the same stalled WebSocket.
      const policy = retry?.enabled ? { ...retry, maxRetries: Math.min(retry.maxRetries, 1) } : retry;
      let retrying = false;
      const hooks = { ...callbacks, onRetryAttemptStart() {
        retrying = true;
        return callbacks?.onRetryAttemptStart?.();
      } };
      const guarded = (selected, context, options) => {
        const request = retrying ? { ...options, transport: 'sse' } : options;
        retrying = false;
        return { result: () => summaryResult(stream, selected, context, request, { setTimer, clearTimer }) };
      };
      try {
        const plan = summaryPlan(input, model.contextWindow, pi.estimateTokens);
        const focus = plan.input === input ? instructions : [instructions, fastInstructions(plan.prior)].filter(Boolean).join('\n\n');
        const result = await pi.compact(plan.input, model, key, headers, focus, signal, effort, guarded, env, policy, hooks, sessionId);
        return plan.prior ? { ...result, summary: `${plan.prior}\n\n---\n\n## Later changes\n\n${result.summary}` } : result;
      } catch (error) {
        if (!signal.aborted) {
          failedWindow = model.contextWindow;
          deferUntil = now() + COOLDOWN_MS;
        }
        throw error;
      }
    },
  };
}

const promptFile = new URL('../prompts/compaction-fast.md', import.meta.url);
const promptCache = new Map();
const fastInstructions = prior => readVersioned(promptCache, promptFile, () => readFileSync(promptFile, 'utf8').trim())
  .replace('{{mode}}', prior ? 'update' : 'consolidate');

// Pi appends its cumulative file inventory again. Remove only trailing lists whose
// paths are all accounted for by this checkpoint, including reads since modified.
function withoutInventory(text, { read, written, edited }) {
  for (const tag of ['modified-files', 'read-files']) {
    const start = `\n\n<${tag}>\n`, end = `\n</${tag}>`;
    const index = text.lastIndexOf(start);
    if (index < 0 || !text.endsWith(end)) continue;
    const files = text.slice(index + start.length, -end.length).split('\n');
    if (files.every(file => written.has(file) || edited.has(file) || (tag === 'read-files' && read.has(file)))) {
      text = text.slice(0, index);
    }
  }
  return text;
}

// Pi normally rewrites the entire previous checkpoint, then makes a separate request
// for a split turn. Keep its exact cut, file operations and provider usage. Combine
// only when both spans have room, leaving headroom for serialization and the reply.
function summaryPlan(input, window, estimateTokens) {
  if (!input.messagesToSummarize.length) return { input }; // Already just one prefix update.
  const messages = input.isSplitTurn ? input.messagesToSummarize.concat(input.turnPrefixMessages) : input.messagesToSummarize.slice();
  if (input.isSplitTurn) {
    if (!Number.isFinite(window) || typeof estimateTokens !== 'function') return { input };
    let budget = Math.floor(window * 0.7) - Math.ceil((input.previousSummary?.length ?? 0) / 4);
    for (const message of messages) {
      const tokens = estimateTokens(message);
      // Pi serializes at most 2,000 characters of each tool result into a summary request.
      budget -= 16 + (message.role === 'toolResult' ? Math.min(tokens, 600) : tokens);
      if (!(budget >= 0)) return { input };
    }
  }
  // Bound carried history to about 5% of the window (at most 12k estimated tokens).
  // Beyond that, let Pi consolidate instead of accumulating an unbounded list of updates.
  const prior = withoutInventory(input.previousSummary ?? '', input.fileOps);
  const carry = prior && prior.length <= Math.min(48000, window / 5);
  if (carry) messages.unshift({ role: 'compactionSummary', summary: prior, timestamp: 0, tokensBefore: input.tokensBefore });
  return {
    input: { ...input, isSplitTurn: false, messagesToSummarize: messages, turnPrefixMessages: [],
      previousSummary: carry ? undefined : input.previousSummary },
    prior: carry ? prior : undefined,
  };
}

// Provider errors can include request data. Classify them here; never persist the text or summary.
function cause(message) {
  if (typeof message !== 'string') return 'unknown';
  if (/timeout|timed out/i.test(message)) return 'timeout';
  if (/usage limit|quota|rate limit/i.test(message)) return 'limit';
  if (/websocket|socket|connection|network|fetch failed|terminated|TLS/i.test(message)) return 'transport';
  if (/token cap|context overflow/i.test(message)) return 'length';
  return 'unknown';
}

export function compactionLog(record, now = () => performance.now()) {
  let attempt = 0, active;
  return event => {
    if (event.type === 'compaction_start') {
      const reason = ['threshold', 'manual', 'overflow'].includes(event.reason) ? event.reason : 'unknown';
      active = { start: now(), facts: { attempt: ++attempt, reason }, retries: 0 };
      record('durable_compaction_started', active.facts);
    } else if (active && event.type === 'summarization_retry_scheduled') {
      record('durable_compaction_retry', { ...active.facts, retry: ++active.retries, cause: cause(event.errorMessage) });
    } else if (active && event.type === 'compaction_end') {
      const status = event.aborted ? 'cancelled' : event.errorMessage ? 'failed' : 'completed';
      record('durable_compaction_finished', { ...active.facts, status, ms: Math.round(now() - active.start), retries: active.retries,
        ...(status === 'failed' && { cause: cause(event.errorMessage) }) });
      active = undefined;
    }
  };
}
