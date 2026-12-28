import { isHandshakeFailure } from './handshake-retry-extension.mjs';

// Only facts from this attempt belong in a receipt. Never copy provider payloads, tool arguments or results.
export const isRoutineAttempt = request => request.quietCheck === true || request.purpose === 'work-look';

export const quotaWait = message => typeof message === 'string'
  ? /^Quota reached\. Please wait ((?:\d{1,3}h)?(?:\d{1,3}m)?\d{1,3}s)\.(?:\s|$)/.exec(message)?.[1] : undefined;

const SAFE_RESET = /^\d{1,3}[dhms](?:\s?\d{1,3}[dhms]){0,3}$/;
const ULTRA_ALLOWANCE_DIRECT = /^(?:429\s+)?You've reached (?:your monthly|today's) Google AI Ultra (?:allowance|limit) in third-party apps\.(?:\s|$)/i;
const ULTRA_ALLOWANCE_HINT = /^429\s+[^\n{}]*\bMonthly Google AI Ultra allowance reached(?:\s*\(resets in ([^)\n]+)\))?\. Use a Gemini API key until then\. Learn more: https:\/\/ai\.dev\/connect$/i;

/**
 * Recognizes Pi's Google AI Ultra third-party app allowance exhaustion (HTTP 429) without retaining
 * arbitrary provider payloads or paid API-key fallback advice.
 */
export const googleAiUltraAllowance = message => {
  if (typeof message !== 'string') return undefined;
  const direct = ULTRA_ALLOWANCE_DIRECT.test(message);
  const hint = direct ? null : ULTRA_ALLOWANCE_HINT.exec(message);
  if (!direct && !hint) return undefined;
  const rawWait = hint?.[1]?.trim() ?? /\bResets in ([^.\n]+)\./i.exec(message)?.[1]?.trim();
  const wait = rawWait && SAFE_RESET.test(rawWait) ? rawWait : undefined;
  return wait ? { wait } : {};
};

function providerCause(message) {
  if (typeof message !== 'string') return { cause: 'unknown' };
  const wait = quotaWait(message);
  if (wait) return { cause: 'usage_limit', wait };
  const ultra = googleAiUltraAllowance(message);
  if (ultra) return ultra.wait ? { cause: 'usage_limit', wait: ultra.wait } : { cause: 'usage_limit' };
  if (/^(?:Codex error: )?The usage limit has been reached\.?$/i.test(message)) return { cause: 'usage_limit' };
  if (isHandshakeFailure(message)) return { cause: 'connectivity' };
  if (/^(?:fetch failed: )?(?:getaddrinfo (?:ENOTFOUND|EAI_AGAIN) \S+|Connect Timeout Error[^\n]*\(UND_ERR_CONNECT_TIMEOUT\)|connect ETIMEDOUT \S+)$/.test(message)) return { cause: 'connectivity' };
  return { cause: 'unknown' };
}

const stages = new Map(Object.entries({
  before_dispatch: 'before dispatch', startup: 'during runner startup', prompt_accepted: 'after the runner accepted the prompt',
  model_request: 'at the model request', model_response: 'after model output began', after_tools: 'after tools started', finalizing: 'while finalizing the check',
}));

export function routineFailureLine({ stage, cause, wait, tools, responseInterrupted, responseUnfinished }) {
  const where = stages.get(stage);
  const why = cause === 'connectivity' ? 'Could not connect to the model provider.'
    : cause === 'usage_limit' ? `The provider reported a usage limit. ${typeof wait === 'string' && SAFE_RESET.test(wait) ? `Reported wait: ${wait}.` : 'Reset time unknown.'}`
      : cause === 'cancelled' ? 'The run was cancelled.' : cause === 'code_tool_crash' ? 'Pi crashed in its code tool.' : 'Cause unknown.';
  const toolLine = tools ? `Tool results${tools.partial ? ' (partial record)' : ''}: ${tools.succeeded} succeeded, ${tools.failed} failed, ${tools.unconfirmed} unconfirmed.`
    : ['model_request', 'model_response'].includes(stage) ? 'No tool start recorded.' : '';
  return [where ? `Routine stopped ${where}.` : 'Routine stopped. Stage unknown.', responseInterrupted ? 'The model response was interrupted.' : responseUnfinished && 'No response end was recorded.', why, toolLine].filter(Boolean).join(' ');
}

/** A tool-call delta is model output. Only execution events attest that a tool ran. */
export function routineAttempt() {
  let stage = 'startup', provider, openResponse = false, abortedResponse = false, sawTool = false, partial = false;
  const calls = new Map();
  const modelRequest = () => { if (stage === 'startup' || stage === 'prompt_accepted') stage = 'model_request'; };
  return {
    prompted() { if (stage === 'startup') stage = 'prompt_accepted'; },
    finalizing() { stage = 'finalizing'; },
    observe({ type, message, assistantMessageEvent, toolCallId, isError, aborted }) {
      if (type === 'auto_retry_start' || (type === 'message_start' && message?.role === 'assistant')) {
        provider = undefined;
        abortedResponse = false;
        openResponse = type === 'message_start';
        if (openResponse) modelRequest();
      } else if (type === 'message_update' && ['text_delta', 'thinking_delta', 'toolcall_delta'].includes(assistantMessageEvent?.type) && assistantMessageEvent.delta?.length) {
        openResponse = true;
        if (!sawTool) stage = 'model_response';
      } else if (type === 'message_end' && message?.role === 'assistant') {
        modelRequest();
        if (!sawTool && Array.isArray(message.content) && message.content.some(part => part.type === 'toolCall' || part.text || part.thinking)) stage = 'model_response';
        provider = message.stopReason === 'error' ? providerCause(message.errorMessage) : undefined;
        abortedResponse = message.stopReason === 'aborted';
        openResponse = false;
      } else if (type === 'agent_settled' && aborted && openResponse) {
        abortedResponse = true;
      } else if (type === 'tool_execution_start' || type === 'tool_execution_end') {
        sawTool = true;
        stage = 'after_tools';
        if (typeof toolCallId !== 'string' || !toolCallId || toolCallId.length > 256 || (calls.size >= 256 && !calls.has(toolCallId))) partial = true;
        else if (type === 'tool_execution_end') calls.set(toolCallId, isError === true ? 'failed' : isError === false ? 'succeeded' : 'unconfirmed');
        else if (!calls.has(toolCallId)) calls.set(toolCallId, 'unconfirmed');
      }
    },
    failure({ modelFailed, cancelled, interrupted } = {}) {
      const tools = { succeeded: 0, failed: 0, unconfirmed: 0 };
      for (const outcome of calls.values()) tools[outcome]++;
      return { stage, ...(cancelled ? { cause: 'cancelled' } : (modelFailed && provider) || { cause: 'unknown' }),
        ...(abortedResponse || (interrupted && openResponse) ? { responseInterrupted: true } : openResponse ? { responseUnfinished: true } : {}),
        ...(sawTool ? { tools: { ...tools, ...(partial ? { partial: true } : {}) } } : {}) };
    },
  };
}
