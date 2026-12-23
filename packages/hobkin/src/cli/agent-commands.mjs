import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join, isAbsolute } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { runAgentInventory } from './agent-inventory.mjs';
import { replyControl } from './agent-reply-control.mjs';
import { childControl } from './agent-child-control.mjs';
import { inspectOps, parseInspection, runInspection } from './agent-inspect.mjs';

export const AGENT_COMMANDS_HELP = `  agents list [--kind main|durable|job] [--state STATE] [--json]  discover live agents
  agents show ID [--json]  read one exact kind-qualified identity
  agents tasks KIND:ID [--json]  inspect the retained native task list (read-only)
  agents activity KIND:ID [--turn N] [--before CURSOR] [--json]  inspect retained structured activity
  agents children KIND:ID [--json]  inspect retained descendants (read-only)
  agents child message|interrupt|stop durable:ID CHILD --lifecycle ID [TEXT] [--json]  requires independent native approval
  agents reply durable:ID --turn N OFFER [--json]  request an exact offered reply only after independent native approval
  agents files durable:ID [--turn N] [--json]  inspect a completed turn's changed-file card and current reply offers
  agent-schedules list|runs --owner KIND:ID [--json]  inspect owner-bound schedule states and history (read-only)
  agent-schedules run|pause|resume|cancel ID --owner KIND:ID [--json]  control this exact schedule only after independent native approval
  agents rename ID NAME | change-model ID MODEL | change-effort ID LEVEL
  agents stop ID for-now|not-approved | force ID | end ID | reopen ID
  agents new --folder ABS|~ (--tier fast|mid|high|max | --engine pi|claude|antigravity [--model MODEL] [--effort LEVEL])
    --machine local|NAME --subagents local|NAME --grant none|project
    [--workspace NAME --source empty|project --testing yes|no] [--title TITLE]
    (--wait | --first-message-file FILE|-)
  agents compute [--json]  discover currently eligible compute destinations
  A native Mac uses --engine antigravity --model gemini-4-neon-high --machine NAME --subagents local, without --workspace.
  For a native Mac, --grant none defaults to its own ~/Poetry (no --folder required). Use --folder ABS --grant project to send a committed project.
  Only operations supported by the current live runtime are available. Agent mutations support --preview and --json. Applying a change requires separate native human approval.
  Use exact handles such as durable:a1b2c3d4, job:run-id or main:main, never a display name. All commands accept --home directory.
`;
const helpWords = ['help', '--help', '-h'];
const verbs = ['rename', 'change-model', 'change-effort', 'stop', 'force', 'end', 'reopen'];
const safeHandle = /^(?:main:main|durable:[a-f0-9]{8}|job:[A-Za-z0-9][A-Za-z0-9._:-]{0,127})$/;
const identifiers = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const printable = (value, max) => typeof value === 'string' && Boolean(value.trim()) && value.length <= max && !controls.test(value);
const machineName = value => /^(?:local|[a-z0-9][a-z0-9-]{0,31})$/.test(value);
const invalid = () => { throw Error('Invalid agents command. Run hobkin agents --help.'); };
const badReceipt = () => { throw Error('Invalid agent operation receipt from Hobkin host.'); };

export function parseAgentCommands(args) {
  const words = [...args];
  const op = words.shift();
  if (helpWords.includes(op) && !words.length) return { help: true };
  if (!['list', 'show', 'tasks', 'new', 'compute', ...inspectOps, ...verbs].includes(op)) invalid();
  if (words.length === 1 && helpWords.includes(words[0])) return { help: true };
  if (op === 'list' || op === 'show') return { inventory: [op, ...words] };
  if (inspectOps.includes(op)) return parseInspection(op, words);
  const take = check => {
    const value = words.shift();
    if (typeof value !== 'string' || value.startsWith('--') || value === '-h' || !check(value)) invalid();
    return value;
  };
  const action = { op };
  if (op === 'tasks') {
    action.id = take(value => safeHandle.test(value));
    if (words.length && (words.length !== 1 || words[0] !== '--json')) invalid();
    return { action, json: words[0] === '--json' };
  }
  if (verbs.includes(op)) {
    action.id = take(value => safeHandle.test(value));
    if (op === 'rename') action.value = take(value => printable(value, 120) && value.trim() === value);
    if (op === 'change-model') action.value = take(value => identifiers.test(value));
    if (op === 'change-effort') action.value = take(value => ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'default'].includes(value));
    if (op === 'stop') action.value = take(value => ['for-now', 'not-approved'].includes(value));
  }
  const options = {};
  const text = max => value => printable(value, max);
  const checks = {
    folder: value => printable(value, 1024) && (isAbsolute(value) || value === '~'), tier: value => ['fast', 'mid', 'high', 'max'].includes(value),
    engine: value => ['pi', 'claude', 'antigravity'].includes(value), model: value => identifiers.test(value),
    effort: value => ['off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'default'].includes(value),
    machine: machineName, subagents: machineName, grant: value => ['none', 'project'].includes(value),
    workspace: value => /^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(value), source: value => ['empty', 'project'].includes(value), testing: value => ['yes', 'no'].includes(value),
    title: text(120), 'first-message-file': text(2048),
  };
  while (words.length) {
    const flag = words.shift();
    if (!flag.startsWith('--')) invalid();
    const name = flag.slice(2);
    if (Object.hasOwn(options, name)) invalid();
    if (name === 'json' || name === 'preview' && op !== 'compute' || name === 'wait' && op === 'new') options[name] = true;
    else if (op === 'new' && Object.hasOwn(checks, name)) options[name] = take(checks[name]);
    else invalid();
  }
  if (op === 'new') {
    const { tier, engine, model, effort, machine, subagents, grant, workspace, source, testing, title } = options;
    if (Boolean(tier) === Boolean(engine) || !machine || !subagents || !grant || Boolean(options.wait) === Boolean(options['first-message-file'])) invalid();
    if (tier && (model || effort) || engine === 'pi' && (!model || !model.includes('/') || !effort || effort === 'default') || engine && engine !== 'pi' && ['off','minimal'].includes(effort)) invalid();
    if (Boolean(workspace) !== Boolean(source) || Boolean(workspace) !== Boolean(testing) || workspace && machine === 'local' || machine !== 'local' && subagents !== 'local' || source === 'empty' && options.folder !== '~' || source === 'project' && options.folder === '~') invalid();
    const nativeMac = engine === 'antigravity' && machine !== 'local' && subagents === 'local' && !workspace && /^gemini-[a-z0-9][a-z0-9._-]{0,120}$/.test(model ?? '');
    if ((machine !== 'local' || subagents !== 'local') && ['claude','antigravity'].includes(engine) && !nativeMac) invalid();
    if (!options.folder && !(nativeMac && grant === 'none')) invalid();
    action.cwd = options.folder ?? '~';
    if (nativeMac && grant !== (action.cwd === '~' ? 'none' : 'project')) invalid();
    action.engine = tier ? { kind: 'tier', tier } : { kind: engine, ...(model ? { model } : {}), ...(effort ? { effort } : {}) };
    Object.assign(action, { machine, subagents, grant, ...(workspace ? { workspace: { name: workspace, source, testing: testing === 'yes' } } : {}), ...(title ? { title } : {}), ...(options['first-message-file'] ? { firstMessageFile: options['first-message-file'] } : {}) });
  }
  return { action, json: !!options.json, preview: !!options.preview };
}

async function context(root) {
  let home, dataRoot;
  try {
    home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error();
    dataRoot = resolveDataRoot(home);
  } catch { throw Error('Could not resolve the selected verified Hobkin home.'); }
  let address;
  try { address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8')); }
  catch { throw Error('Hobkin is not running in the selected home, or its host address is invalid.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  const request = async (route, payload, query = '', timeout = 8000) => {
    let response;
    try {
      response = await fetch(`http://127.0.0.1:${port}${route}${query}`, {
        method: payload === undefined ? 'GET' : 'POST', redirect: 'manual', signal: AbortSignal.timeout(timeout),
        headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot), ...(payload === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(payload === undefined ? {} : { body: JSON.stringify(payload) }),
      });
      if (response.status === 404) return { body: null, status: 404, ok: false };
      if (!response.body) throw Error();
      const chunks = []; let size = 0;
      for await (const chunk of response.body) { size += chunk.length; if (size > 65536) { badReceipt(); } chunks.push(chunk); }
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      return { body, status: response.status, ok: response.ok };
    } catch { throw Error('Agent operation unavailable or result unknown. Do not retry a mutation blindly.'); }
  };
  return { home, token, request };
}

const scopes = ['read', 'identity', 'current-run', 'future-turns', 'current-and-future-turns', 'durable-conversation', 'reopen-conversation'];
const lifecycleErrors = ['invalid', 'forbidden', 'unauthorized', 'unsupported', 'unavailable', 'stale', 'cancelled', 'busy', 'unconfirmed', 'indeterminate'];
const digest = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
class EndCleanupUnconfirmed extends Error {
  constructor(id) {
    super(`Agent operation: ${id} persisted as ended; process cleanup is unconfirmed.`);
    this.receipt = { ok: false, error: { code: 'unconfirmed' }, persisted: { id, state: 'ended' } };
  }
}
class BindingApplyUnconfirmed extends Error {
  constructor(persisted) {
    super(`Agent operation: ${persisted.id} saved ${persisted.model} at ${persisted.effort} for future turns; live application is unconfirmed.`);
    this.receipt = { ok: false, error: { code: 'unconfirmed' }, persisted };
  }
}
function lifecycleReceipt(result, ctx, action, preview) {
  const { body, ok } = result;
  if (result.status === 404) throw Error('Agent operation unsupported on the current host.');
  if (body?.ok === false && lifecycleErrors.includes(body.error?.code)) {
    if (!ok && result.status === 503 && !preview && action.op === 'end' && action.id.startsWith('durable:')
      && body.error.code === 'unconfirmed' && body.persisted?.id === action.id && body.persisted.state === 'ended') {
      throw new EndCleanupUnconfirmed(action.id);
    }
    const persisted = body.persisted;
    if (!ok && result.status === 503 && !preview && ['change-model', 'change-effort'].includes(action.op) && body.error.code === 'unconfirmed'
      && persisted?.id === action.id && persisted.scope === 'future-turns' && safeText(persisted.model, ctx.token, 256) && safeText(persisted.effort, ctx.token, 256)
      && persisted[action.op === 'change-model' ? 'model' : 'effort'] === action.value) {
      throw new BindingApplyUnconfirmed({ id: persisted.id, scope: persisted.scope, model: persisted.model, effort: persisted.effort });
    }
    throw Error(`Agent operation: ${body.error.code}.`);
  }
  if (!ok || body?.ok !== true || body.home !== ctx.home || body.preview !== preview || !scopes.includes(body.scope)) badReceipt();
  const row = body.agent;
  if (!row || row.id !== action.id || !safeHandle.test(row.id) || row.kind !== action.id.split(':')[0] || !printable(row.name, 256) || row.name.includes(ctx.token) || row.id.includes(ctx.token) || !['working', 'waiting', 'running', 'idle', 'ended', 'unknown'].includes(row.state)) badReceipt();
  if (!digest(body.binding) || (action.op === 'show') !== (body.scope === 'read')) badReceipt();
  for (const key of ['model', 'effort', 'run']) if (row[key] !== undefined && !safeText(row[key], ctx.token, 256)) badReceipt();
  if (body.message !== undefined && !safeText(body.message, ctx.token, 512)) badReceipt();
  if (body.outcome !== undefined && (preview || body.outcome !== 'cancellation-requested' || row.kind !== 'durable' || row.state !== 'working' || !['end', 'stop'].includes(action.op))) badReceipt();
  return { agent: { id: row.id, kind: row.kind, name: row.name, state: row.state,
    ...(row.model === undefined ? {} : { model: row.model }), ...(row.effort === undefined ? {} : { effort: row.effort }), ...(row.run === undefined ? {} : { run: row.run }) },
    scope: body.scope, binding: body.binding, message: body.message, outcome: body.outcome };
}

async function runLifecycle(ctx, action, preview) {
  const input = { v: 1, id: action.id, action: action.op, ...(action.value !== undefined ? { value: action.value } : {}) };
  const receipt = lifecycleReceipt(await ctx.request('/agents/lifecycle', { ...input, preview: true }), ctx, action, true);
  if (preview) return { status: 'preview', agent: receipt.agent, scope: receipt.scope, action: action.op, ...(action.value === undefined ? {} : { value: action.value }) };
  const applied = lifecycleReceipt(await ctx.request('/agents/lifecycle', { ...input, preview: false, binding: receipt.binding }, '', 180000), ctx, action, false);
  if (applied.binding !== receipt.binding || applied.scope !== receipt.scope || JSON.stringify(applied.agent) !== JSON.stringify(receipt.agent)) badReceipt();
  return { status: applied.outcome ?? 'applied', ...(applied.outcome ? { outcome: 'unknown' } : {}), agent: applied.agent, scope: applied.scope, action: action.op, ...(action.value === undefined ? {} : { value: action.value }), ...(applied.message === undefined ? {} : { message: applied.message }) };
}

const launchErrors = ['refused', 'indeterminate', 'conflict', 'invalid', 'wrong-home-or-unavailable', 'forbidden', 'unauthorized', 'unsupported', 'unavailable'];
const safeText = (value, token, max) => printable(value, max) && !value.includes(token);
function launchResult(result, expected) {
  const { body, ok } = result;
  if (result.status === 404) throw Error('Agent launch unsupported on the current host.');
  if (body?.status === 'refused' && body.reason === 'engine-unavailable') throw Error('Agent launch refused: selected engine unavailable.');
  if (body?.status === 'refused' && body.reason === 'confirmation-timed-out') throw Error('Agent launch refused: confirmation sheet timed out without approval.');
  if (body?.status === 'refused' && body.reason === 'confirmation-unavailable') throw Error('Agent launch refused: confirmation sheet unavailable (no single active Hobkin window or another question is already open).');
  if (launchErrors.includes(body?.status)) throw Error(`Agent launch: ${body.status}.`);
  if (!ok || body?.status !== expected) badReceipt();
  return body;
}
function poolTarget(value, token) {
  const { name, workerId, pairedAt, pairingId } = value ?? {};
  if (!safeText(name, token, 32) || !machineName(name) || name === 'local'
    || !safeText(workerId, token, 36) || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(workerId)
    || !safeText(pairedAt, token, 24) || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(pairedAt)
    || !safeText(pairingId, token, 64) || !/^[0-9a-f]{64}$/.test(pairingId)) return null;
  return { name, workerId, pairedAt, pairingId };
}
const poolCaps = ['durable-chat-v1', 'owned-subagent-v1', 'ludicrous-packet-v1', 'workspace-chat-v1', 'test-chat-v1', 'native-mac-v1'];
async function compute(ctx) {
  const body = launchResult(await ctx.request('/agents/compute'), 'available');
  if (!Array.isArray(body.machines) || body.machines.length > 128) badReceipt();
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const machines = body.machines.map(row => {
    if (!safeText(row?.name, ctx.token, 32) || !machineName(row.name) || row.name === 'local' || ![row.occupied, row.slots, row.free].every(count) || typeof row.eligible !== 'boolean' || typeof row.revoked !== 'boolean' || ![true, false, null].includes(row.reachable)) badReceipt();
    const capabilities = row.capabilities ?? [];
    if (!Array.isArray(capabilities) || capabilities.length > 32 || !capabilities.every(value => poolCaps.includes(value))) badReceipt();
    return { name: row.name, eligible: row.eligible, revoked: row.revoked, reachable: row.reachable, occupied: row.occupied, slots: row.slots, free: row.free, capabilities, target: poolTarget(row, ctx.token) };
  });
  if (new Set(machines.map(row => row.name)).size !== machines.length) badReceipt();
  if (!Array.isArray(body.jobs) || body.jobs.length > 512 || !Array.isArray(body.defaults) || body.defaults.length > 128) badReceipt();
  const jobs = body.jobs.map(row => {
    if (!row || !(row.machine === null || safeText(row.machine, ctx.token, 32) && machineName(row.machine)) || !['queued','sending','accepted','running'].includes(row.state) || row.ahead !== undefined && !count(row.ahead)) badReceipt();
    return { machine: row.machine, state: row.state, ...(row.ahead !== undefined ? { ahead: row.ahead } : {}) };
  });
  const defaults = body.defaults.map(row => {
    if (!row || !['home','project'].includes(row.scope)) badReceipt();
    const machine = row.machine === null ? null : poolTarget(row.machine, ctx.token)?.name;
    const subagents = row.subagents === null ? null : poolTarget(row.subagents, ctx.token)?.name;
    if (machine === undefined || subagents === undefined) badReceipt();
    if (row.workspace !== undefined && (!row.workspace || !safeText(row.workspace.name, ctx.token, 48) || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,47}$/.test(row.workspace.name) || !['empty','project'].includes(row.workspace.source) || row.workspace.testing !== false)) badReceipt();
    const workspace = row.workspace ? { name: row.workspace.name, source: row.workspace.source, testing: false } : undefined;
    return { scope: row.scope, machine, subagents, ...(workspace ? { workspace } : {}) };
  });
  return { machines, jobs, defaults };
}
async function firstMessage(file) {
  if (!file) return undefined;
  try {
    const { createReadStream } = await import('node:fs');
    const { stat } = await import('node:fs/promises');
    if (file !== '-' && !(await stat(file)).isFile()) throw Error();
    const chunks = []; let size = 0;
    for await (const chunk of file === '-' ? process.stdin : createReadStream(file)) {
      size += chunk.length;
      if (size > 131072) throw Error();
      chunks.push(chunk);
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
    if (!text.trim() || text.length > 32768 || /[\p{Cf}\p{Zl}\p{Zp}]/u.test(text) || /[\x00-\x08\x0b-\x1f\x7f-\x9f]/.test(text)) throw Error();
    return text;
  } catch { throw Error('Could not read a nonempty first message (maximum 32768 characters and 131072 bytes).'); }
}
const transfers = ['Committed Git project files at the displayed revision (not uncommitted files)', 'Chat messages and conversation context', 'Subagent task instructions and project context', 'Permission to build and test in the named workspace'];
function projectEngine(engine) {
  return { kind: engine.kind, ...(engine.tier ? { tier: engine.tier } : {}), ...(engine.model ? { model: engine.model } : {}), ...(engine.effort ? { effort: engine.effort } : {}) };
}
function validPlanEngine(actual, requested, token) {
  if (!actual || !['tier','pi','claude','antigravity'].includes(actual.kind)
    || actual.model !== undefined && (!safeText(actual.model, token, 256) || !identifiers.test(actual.model))
    || actual.effort !== undefined && !['off','minimal','low','medium','high','xhigh','max','default'].includes(actual.effort)
    || actual.tier !== undefined && actual.tier !== null && !['fast','mid','high','max'].includes(actual.tier)) return false;
  if (requested.kind === 'tier') return actual.kind !== 'tier' || actual.tier === requested.tier;
  return actual.kind === requested.kind && (requested.model === undefined || actual.model === requested.model) && (requested.effort === undefined || actual.effort === requested.effort);
}
const sameTarget = (a, b) => a === undefined && b === undefined || !!a && !!b && ['name', 'workerId', 'pairedAt', 'pairingId'].every(key => a[key] === b[key]);
const sameFields = (a, b, keys) => a && b && keys.every(key => a[key] === b[key]);
async function runNew(ctx, action, preview) {
  const { cwd, engine, title, machine, subagents, workspace, grant, firstMessageFile } = action;
  const text = await firstMessage(firstMessageFile);
  const remote = machine !== 'local' || subagents !== 'local';
  const nativeMac = machine !== 'local' && engine.kind === 'antigravity';
  const macHome = nativeMac && cwd === '~';
  if (grant !== ((machine !== 'local' && workspace?.source !== 'empty' && !macHome || subagents !== 'local') ? 'project' : 'none')) throw Error('Grant choice does not match the selected destinations and workspace source.');
  const machines = remote ? (await compute(ctx)).machines : [];
  function select(name, capability) {
    if (name === 'local') return undefined;
    const row = machines.find(item => item.name === name);
    if (!row?.target || row.revoked || row.reachable !== true || !row.free || !row.capabilities.includes(capability)) throw Error('Selected compute destination unavailable for this launch.');
    return row.target;
  }
  const payload = { cwd, engine, grant, ...(title ? { title } : {}), ...(workspace ? { workspace } : {}), ...(text ? { text } : {}) };
  const machineTarget = select(machine, nativeMac ? 'native-mac-v1' : workspace ? workspace.testing ? 'test-chat-v1' : 'workspace-chat-v1' : 'durable-chat-v1');
  const subagentMachine = select(subagents, 'owned-subagent-v1');
  if (machineTarget) payload.machine = machineTarget;
  if (subagentMachine) payload.subagentMachine = subagentMachine;
  const expectedTransfers = nativeMac ? [macHome ? 'Only your message goes to the native Mac. Gemini starts in ~/Poetry there, chooses the project and can run commands. No local project files are sent.' : 'Filtered committed source and your message to a native Mac. Gemini can run commands there. Files and evidence return for review only.'] : [...(grant === 'project' ? [transfers[0]] : []), ...(machineTarget ? [transfers[1]] : subagentMachine ? [transfers[2]] : []), ...(workspace?.testing ? [transfers[3]] : [])];
  const { version, plan, executionAvailable } = launchResult(await ctx.request('/agents/new/preview', payload), 'preview');
  if (typeof executionAvailable !== 'boolean' || !digest(version) || !plan || !safeText(plan.cwd, ctx.token, 2048) || !isAbsolute(plan.cwd) || (grant === 'project') !== (typeof plan.revision === 'string' && /^[a-f0-9]{40,64}$/.test(plan.revision)) || plan.firstMessage !== (text ? 'send' : 'wait')
    || !validPlanEngine(plan.engine, engine, ctx.token) || plan.grant !== grant || !sameTarget(plan.machine, machineTarget) || !sameTarget(plan.subagentMachine, subagentMachine)
    || (workspace ? !sameFields(plan.workspace, workspace, ['name', 'source', 'testing']) : plan.workspace !== undefined)
    || plan.title !== title || !Array.isArray(plan.transfer) || plan.transfer.length !== expectedTransfers.length || !plan.transfer.every((item, index) => item === expectedTransfers[index])) badReceipt();
  const details = { firstMessage: plan.firstMessage, engine: projectEngine(plan.engine), machine, subagents, grant, ...(workspace ? { workspace } : {}), transfers: plan.transfer, ...(grant === 'project' ? { revision: plan.revision } : {}) };
  if (preview) return { status: 'preview', ...details, executionAvailable };
  if (!executionAvailable) throw Error('Agent launch unavailable on the current host.');
  const created = launchResult(await ctx.request('/agents/new', { ...payload, version }, '', 180000), 'created');
  if (!safeHandle.test(created.id) || !created.id.startsWith('durable:') || created.id.includes(ctx.token) || created.run !== (text ? `hobkin:${created.id.slice('durable:'.length)}:1` : null)) badReceipt();
  return { status: 'created', id: created.id, run: created.run, ...(created.warning !== undefined ? { warning: true } : {}) };
}

async function taskRows(ctx, id) {
  const { status, ok, body } = await ctx.request('/agents/tasks', undefined, `?id=${id}`);
  if (status === 404) throw Error('Agent tasks unsupported on the current host.');
  if (status === 410) throw Error('Agent tasks: stale identity.');
  if (status === 409) throw Error('Agent tasks: wrong-home.');
  if (status === 503) throw Error('Agent tasks unavailable from the retained activity.');
  if (!ok || body?.ok !== true || body.home !== ctx.home || body.id !== id || body.scope !== 'retained-activity' || !Array.isArray(body.tasks)) badReceipt();
  const taskId = value => typeof value === 'string' && /^\d{1,20}$/.test(value);
  const rows = body.tasks.map((row, index) => {
    if (!taskId(row?.id) || !safeText(row.title, ctx.token, 1024) || !['queued', 'now', 'done'].includes(row.state) || row.order !== index || row.group !== undefined && !safeText(row.group, ctx.token, 1024) || row.blockedBy !== undefined && (!Array.isArray(row.blockedBy) || !row.blockedBy.every(taskId))) badReceipt();
    return { id: row.id, title: row.title, state: row.state, order: row.order, ...(row.group !== undefined ? { group: row.group } : {}), ...(row.blockedBy !== undefined ? { blockedBy: row.blockedBy } : {}) };
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length) badReceipt();
  return { id, scope: body.scope, tasks: rows };
}

export async function runAgentCommands(root, args) {
  const parsed = parseAgentCommands(args);
  if (parsed.help) return AGENT_COMMANDS_HELP;
  if (parsed.inventory) {
    try { return await runAgentInventory(root, parsed.inventory); }
    catch (error) {
      const [op, id] = parsed.inventory;
      // Only an exact durable missing from a successful inventory can be looked up in ended history.
      if (op !== 'show' || !/^durable:[a-f0-9]{8}$/.test(id ?? '') || error.message !== 'Agent not listed in the live inventory.') throw error;
      const ctx = await context(root);
      const { agent } = lifecycleReceipt(await ctx.request('/agents/lifecycle', { v: 1, id, action: 'show', preview: false }), ctx, { id, op: 'show' }, false);
      if (agent.state !== 'ended') throw Error('Agent inventory changed. Read again.');
      const row = { ...agent, owner: 'user', project: 'unknown', model: 'unknown', effort: 'unknown' };
      return parsed.inventory.includes('--json') ? `${JSON.stringify(row)}\n` : `${row.id}  ${row.name}  ${row.state}  owner=user project=unknown model=unknown effort=unknown\n`;
    }
  }
  const ctx = await context(root);
  const { action, preview, json } = parsed;
  let result;
  if (inspectOps.includes(action.op)) {
    result = await runInspection(ctx, action);
  } else if (action.op === 'tasks') {
    result = await taskRows(ctx, action.id);
  } else if (action.op === 'compute') {
    const data = await compute(ctx);
    const machines = data.machines.map(({ target, ...row }) => ({ ...row, exactPairing: !!target }));
    result = { local: true, machines, jobs: data.jobs, defaults: data.defaults };
  } else result = action.op === 'new' ? await runNew(ctx, action, preview) : await runLifecycle(ctx, action, preview);
  return json ? `${JSON.stringify(result)}\n` : `${JSON.stringify(result, null, 2)}\n`;
}

export async function writeAgentSchedules(root, args, output) {
  if (args.length === 1 && helpWords.includes(args[0])) {
    output.write('agent-schedules list|runs --owner KIND:ID [--json]\nagent-schedules run|pause|resume|cancel ID --owner KIND:ID [--json]  requires independent native approval.\n');
    return 0;
  }
  if (['cancel', 'run', 'pause', 'resume'].includes(args[0])) {
    const [op, id, flag, owner, ...rest] = args;
    const expected = op === 'cancel' ? 'cancelled' : `${op}-requested`;
    if (!/^[a-f0-9]{8}$/.test(id ?? '') || flag !== '--owner' || !safeHandle.test(owner ?? '') || rest.length > 1 || rest.length === 1 && rest[0] !== '--json') invalid();
    const ctx = await context(root);
    const { ok, status, body } = await ctx.request(`/agent-schedules/${op}`, { owner, id }, '', 180000);
    if (status === 404) throw Error('Agent schedule action unsupported on this host.');
    if (!ok && body?.ok === false && ['invalid','forbidden','unauthorized','unavailable','unsupported','stale','busy','declined','indeterminate'].includes(body.code)) throw Error(`Agent schedule action: ${body.code}.`);
    if (!ok || body?.ok !== true || body.status !== expected || body.home !== ctx.home || body.owner !== owner || body.id !== id || JSON.stringify(body).includes(ctx.token)) badReceipt();
    const result = { status: expected, owner, id };
    output.write(`${JSON.stringify(result, null, rest.length ? 0 : 2)}\n`);
    return 0;
  }
  const [op, flag, owner, ...rest] = args;
  if (!['list', 'runs'].includes(op) || flag !== '--owner' || !safeHandle.test(owner ?? '') || rest.length > 1 || rest.length === 1 && rest[0] !== '--json') invalid();
  return writeAgentCommand(root, [`schedule-${op}`, owner, ...rest], output);
}

export async function writeAgentCommand(root, args, output) {
  if (args[0] === 'reply') { output.write(await replyControl(await context(root), args.slice(1))); return 0; }
  if (args[0] === 'child') { output.write(await childControl(await context(root), args.slice(1))); return 0; }
  try {
    output.write(await runAgentCommands(root, args));
    return 0;
  } catch (error) {
    // A partial End is not success. Preserve its bounded native commit evidence even for machine-readable callers.
    if (!(error instanceof EndCleanupUnconfirmed || error instanceof BindingApplyUnconfirmed) || !args.includes('--json')) throw error;
    output.write(`${JSON.stringify(error.receipt)}\n`);
    return 1;
  }
}
