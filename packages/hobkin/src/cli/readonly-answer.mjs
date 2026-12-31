import { homedir, userInfo } from 'node:os';
import { loadPiSdk } from './pi-installation.mjs';

const OPUS = 'claude-opus-5-6';
// Claude Code 2.1.354 reports these bundled components even in --safe-mode with no tools.
const SAFE_BUILTINS = new Set(['cc-plugin-agents-md', 'cc-plugin-privacy', 'cc-plugin-plugin-authoring',
  'cc-plugin-flag-gate', 'cc-plugin-flag', 'cc-plugin-verbs']);

// Keep the picker and the transport in sync. The physical catalog checks the exact model and thinking level at dispatch.
export function supportsReadOnly({ engine, model, effort }) {
  if (!['low', 'medium', 'high', 'xhigh', 'max'].includes(effort)) return false;
  if (engine === 'claude') return model === OPUS || model === 'opus';
  return engine === 'pi' && /^(?:google|google-ai-ultra|openai-codex)\/[\w.-]+$/.test(model);
}
const TIMEOUT_MS = 120_000;
const nonempty = value => typeof value === 'string' && value.trim().length > 0;

async function piRuntime(options) {
  const { ModelRuntime } = await loadPiSdk();
  options.signal.throwIfAborted();
  return ModelRuntime.create(options);
}

async function piAnswer({ model, effort, system, prompt }, signal, createRuntime) {
  // Built-in catalog plus Pi's own request-time authentication. No models.json overrides,
  // virtual routes, provider extensions, project resources, agent loop or session store.
  const runtime = await createRuntime({ modelsPath: null, allowModelNetwork: false, refreshOnCreate: false, signal });
  signal.throwIfAborted();
  const [provider, id] = model.split('/');
  const target = runtime.getPhysicalModel(provider, id);
  if (target?.provider !== provider || target.id !== id || !target.reasoning || target.thinkingLevelMap?.[effort] !== effort) throw Error();
  const answer = await runtime.completeSimple(target, {
    systemPrompt: system, tools: [], messages: [{ role: 'user', content: prompt, timestamp: Date.now() }],
  }, {
    signal, reasoning: effort, toolChoice: 'none', maxRetries: 0, transport: 'sse',
    // Both adapters can echo the requested ID on AssistantMessage even if the wire reports another.
    onProviderStreamEvent(event) {
      const reported = event?.response?.model ?? event?.interaction?.model;
      if (reported !== undefined && reported !== id) throw Error();
    },
  });
  if (answer.role !== 'assistant' || answer.stopReason !== 'stop' || answer.provider !== provider || answer.model !== id
    || (answer.responseModel ?? id) !== id || (answer.providerThinkingLevel ?? effort) !== effort
    || (answer.thinkingLevel ?? effort) !== effort || !Array.isArray(answer.content)) throw Error();
  return answer.content.map(block => {
    if (block.type === 'thinking') return '';
    if (block.type !== 'text' || typeof block.text !== 'string') throw Error();
    return block.text;
  }).join('');
}

function claudeText(output, effort) {
  const records = output.trim().split('\n').map(line => JSON.parse(line));
  const starts = records.filter(line => line.type === 'system' && line.subtype === 'init');
  const [init] = starts;
  if (starts.length !== 1 || records.some(line => line.type === 'control_response' && line.response?.subtype !== 'success')) throw Error();
  const assistants = records.filter(line => line.type === 'assistant');
  const results = records.filter(line => line.type === 'result');
  const [result] = results;
  const plugins = init.plugins ?? [];
  if (!Array.isArray(init.tools) || [init.tools, init.mcp_servers, init.skills].some(list => list?.length)
    || !Array.isArray(plugins) || plugins.some(p => p?.path !== 'builtin' || !SAFE_BUILTINS.has(p.name))
    || !assistants.length || results.length !== 1 || result.subtype !== 'success' || result.is_error !== false
    || result.num_turns !== 1 || result.stop_reason !== 'end_turn') throw Error();
  // The alias and launch settings are not evidence of the model that answered.
  for (const line of assistants) {
    if (line.error || line.parent_tool_use_id || line.message.role !== 'assistant' || line.message.model !== OPUS
      || (line.perTurnEffort ?? line.effort ?? effort) !== effort
      || line.message.content.some(block => !['text', 'thinking', 'redacted_thinking'].includes(block.type))) throw Error();
  }
  return result.result;
}

async function claudeAnswer({ system, prompt, effort }, signal, spawn) {
  // Use first-party sign-in, not --bare (which disables it). Keep both prompts off argv.
  const init = { type: 'control_request', request_id: 'init', request: { subtype: 'initialize', systemPrompt: system } };
  const user = { type: 'user', message: { role: 'user', content: prompt }, parent_tool_use_id: null, session_id: '' };
  const home = homedir();
  const { username } = userInfo(); // First-party sign-in looks up this account in the macOS keychain.
  const child = spawn({
    cmd: ['claude', '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--await-initialize',
      '--restricted', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--settings', '{"disableAllHooks":true}',
      '--tools', '', '--permission-mode', 'dontAsk', '--permission-prompts', 'none', '--no-session-persistence',
      '--max-turns', '1', '--model', OPUS, '--effort', effort],
    cwd: '/var/empty', // macOS system-owned empty folder, never the project or the caller's home.
    env: {
      HOME: home, USER: username, LOGNAME: username, PATH: `${home}/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin`,
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', CLAUDE_CODE_DISABLE_AUTO_MEMORY: '1',
      CLAUDE_CODE_DISABLE_FILE_MENTIONS: '1', CLAUDE_CODE_DISABLE_ATTACHMENTS: '1',
      CLAUDE_CODE_NO_MODEL_FALLBACK: '1', CLAUDE_CODE_DISABLE_REFUSAL_FALLBACK: '1',
    },
    stdin: new Blob([JSON.stringify(init), '\n', JSON.stringify(user), '\n']), stdout: 'pipe', stderr: 'ignore',
    signal, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
  });
  const [code, output] = await Promise.all([child.exited, new Response(child.stdout).text()]).catch(() => {
    child.kill('SIGKILL');
    throw Error();
  });
  if (code !== 0) throw Error();
  return claudeText(output, effort);
}

/** One text answer only. No retries, model changes, tool handlers or conversation state. */
export async function readonlyAnswer(turn, { createRuntime = piRuntime, spawn = Bun.spawn, deadline = AbortSignal.timeout(TIMEOUT_MS) } = {}) {
  const { engine, model, effort, prompt, system, signal: caller } = turn;
  if (!supportsReadOnly(turn) || !nonempty(prompt) || !nonempty(system) || !(caller instanceof AbortSignal)) {
    throw Error('Invalid read-only answer request.');
  }
  const signal = AbortSignal.any([caller, deadline]);
  try {
    signal.throwIfAborted();
    const text = engine === 'pi'
      ? await piAnswer({ model, effort, system, prompt }, signal, createRuntime)
      : await claudeAnswer({ effort, system, prompt }, signal, spawn);
    signal.throwIfAborted();
    if (!nonempty(text)) throw Error();
    return { text: text.trim(), model: engine === 'pi' ? model : OPUS, effort };
  } catch {
    // Provider errors, child output and caller-supplied abort reasons can contain credentials or prompts.
    if (caller.aborted) throw new DOMException('Read-only answer cancelled.', 'AbortError');
    if (signal.aborted) throw new DOMException('Read-only answer timed out.', 'TimeoutError');
    throw Error('Read-only answer unavailable from the requested model.');
  }
}
