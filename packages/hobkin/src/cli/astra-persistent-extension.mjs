import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const astraExtension = fileURLToPath(import.meta.url);
const astra = 'gpt-6.3-astra';
const endpoints = { openai: 'https://api.openai.com/v1', 'openai-codex': 'https://chatgpt.com/backend-api' };
// Pi 1.10 clamps unknown thinking levels. Give Persistent its own verifiable selection instead.
// The virtual level is only a routing input. Neither provider gets it as a fixed effort.
const virtual = 'hobkin-astra-persistent';
const level = 'high';
const day = 24 * 60 * 60 * 1000;
const timing = new Set(['reasoning_deadline', 'current_time_reminder', 'clock_call', 'clock_call_output']);

/** Check both when listing models and at dispatch: a custom catalog can reuse an official model ID. */
export function supportsPersistent({ id, provider, api, baseUrl } = {}) {
  return id === astra && Object.hasOwn(endpoints, provider) && api === `${provider}-responses`
    && baseUrl?.replace(/\/$/, '') === endpoints[provider];
}

export function piSelection({ model, effort, purpose, launcher }) {
  if (effort !== 'persistent') return { model, effort };
  const provider = Object.keys(endpoints).find(name => model === `${name}/${astra}`);
  if (purpose !== 'durable' || launcher || !provider) throw Error('Persistent requires GPT-6.3 Astra on OpenAI or OpenAI Codex in a local durable chat.');
  return { model: `${provider}/${virtual}`, effort: level };
}

export function observedBinding(state) {
  const { model, thinkingLevel } = state ?? {};
  if (model?.api === 'pi-virtual' && model.id === virtual && Object.hasOwn(endpoints, model.provider) && thinkingLevel === level) {
    return { model: `${model.provider}/${astra}`, effort: 'persistent' };
  }
  return { model: model ? `${model.provider}/${model.id}` : null, effort: typeof thinkingLevel === 'string' && thinkingLevel ? thinkingLevel : null };
}

const expired = 'Astra Persistent reached its 24-hour deadline. Send a new message to continue.';

/** Only known, actionable errors leave the harness. The provider's response may contain private data. */
export function persistentFailure(message) {
  if (typeof message !== 'string') return;
  if (message.includes('reasoning_deadline_exceeded') || message.includes(expired)) return expired;
  if (/unsupported|unknown parameter|not supported|unrecognized|invalid value/i.test(message)
    && /reasoning\.experimental|reasoning\.effort|\b(disabled|clock|persistent)\b/i.test(message)) {
    return 'The provider rejected Astra Persistent. Choose a fixed effort and try again.';
  }
}

// The Responses encoder replays messages, encrypted reasoning and calls. Anchor only the extra
// items it doesn't know about to those same IDs. Never append them to user text or tool results.
function rememberTimes(turn, { output, reminder, provider }) {
  let before = reminder ? [reminder] : [];
  let last;
  for (const item of output) {
    if (timing.has(item?.type)) {
      if (provider !== 'openai') continue;
      if (item.type === 'reasoning_deadline') turn.activation = item;
      (last?.after ?? before).push(item);
    } else if (item?.id) {
      last = { before, after: [] };
      turn.items.set(`${provider}/${item.id}`, last);
      before = [];
    }
  }
}

function persistentPayload(payload, turn, request) {
  const input = [];
  for (const item of payload.input) {
    // Pi also encodes effort changes inline, including after a switch from a fixed model.
    if (item.type === 'configuration_update' && item.reasoning?.effort !== undefined) continue;
    const extras = item.id && turn.items.get(`${request.provider}/${item.id}`);
    if (extras) input.push(...extras.before, item, ...extras.after);
    else input.push(item);
  }
  const include = [...new Set([...(payload.include ?? []), 'reasoning.encrypted_content'])];
  const body = { ...payload, store: false, include, input };
  if (request.provider === 'openai-codex') {
    // ChatGPT's Codex endpoint uses the Codex Persistent wire effort and local time reminders,
    // not the public API's hosted clock. Never retry rejection as a fixed effort.
    input.push(request.reminder);
    return { ...body, reasoning: { ...body.reasoning, effort: 'disabled' } };
  }
  // Compaction may have removed the original response. Keep its activation, not a new 24h window.
  if (turn.activation && !input.includes(turn.activation)) input.push(turn.activation);
  const { effort, ...reasoning } = body.reasoning ?? {};
  const tools = (body.tools ?? []).filter(tool => tool.type !== 'clock');
  tools.push({ type: 'clock' });
  return { ...body, tools, reasoning: { ...reasoning, experimental: { persistent: { deadline: '24h' } } } };
}

export default function astraPersistent(pi) {
  let turn, request, instructions;
  // A new prompt starts a new task. Tool waits, steering and retries within it do not.
  pi.on('before_agent_start', () => { turn = request = undefined; });
  for (const provider of Object.keys(endpoints)) {
    pi.registerVirtualModel({
      provider, id: virtual, name: 'GPT-6.3 Astra · Persistent', thinkingLevels: [level],
      route({ reason }, ctx) {
        const model = ctx.modelRegistry.find(provider, astra);
        if (model?.provider !== provider || !supportsPersistent(model)) throw Error(`Persistent needs the native ${provider}/${astra} route.`);
        // Summaries and direct SDK calls aren't part of the agent's task.
        if (reason === 'direct') return { model, thinkingLevel: level };
        const now = Date.now();
        turn ??= { deadline: now + day, items: new Map() };
        if (now >= turn.deadline) throw Error(expired);
        request = { provider, output: [] };
        if (provider === 'openai-codex') {
          instructions ??= readFileSync(new URL('../prompts/astra-persistent.md', import.meta.url), 'utf8').trim();
          request.reminder = { role: 'developer', content: `${instructions}\nCurrent time: ${new Date(now).toISOString()}. Deadline: ${new Date(turn.deadline).toISOString()}.` };
        }
        return { model, thinkingLevel: level };
      },
    });
  }
  pi.on('before_provider_request', ({ payload }) => {
    if (request && payload?.model === astra) return persistentPayload(payload, turn, request);
  });
  pi.on('provider_stream_event', ({ provider, model, data }) => {
    if (request?.provider !== provider || model !== astra) return;
    if (data?.type === 'response.created') request.output = [];
    if (data?.type === 'response.output_item.done') request.output[data.output_index] = data.item;
  });
  pi.on('message_end', ({ message }) => {
    if (!request || message.role !== 'assistant') return;
    const current = request;
    request = undefined;
    if (message.provider !== current.provider || message.model !== astra) return;
    if (message.stopReason !== 'error' && message.stopReason !== 'aborted') rememberTimes(turn, current);
    // The routing level isn't a historical provider effort when the next call switches back.
    const { providerThinkingLevel, ...reply } = message;
    return { message: reply };
  });
}
