import { constants } from 'node:fs';
import { lstat, open, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';
import { validPlanRunId } from './plan-view-client.mjs';

export const LUDICROUS_CONTROL_HELP = `  ludicrous preflight PROJECT --tier 30|50|100 --idea-file FILE|- [--machine local|NAME] [--json]
  ludicrous plan PROJECT --tier 30|50|100 --idea-file FILE|- [--machine local|NAME] [--preview] [--json]
  ludicrous answers RUN --answers-json FILE|- [--machine local|NAME] [--json]  preview selected answers and omitted defaults
  ludicrous go RUN [--answers-json FILE|-] [--machine local|NAME] [--preview] [--json]
  ludicrous resume RUN | stop RUN [--preview] [--json]
  ludicrous follow RUN [--json]  read the exact live run and its result
  Plan starts planners only; Go is a separate action. Changes require independent native human confirmation.
  Inspection and preview never start agents. No command accepts an approval flag or token. Omitted --machine means local, except Resume retains its approved destination.\n`;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const machineName = value => typeof value === 'string' && /^(?:local|[a-z0-9][a-z0-9-]{0,31})$/.test(value);
const projectName = value => typeof value === 'string' && /^[a-z0-9][a-z0-9-]{0,59}$/.test(value);
const fileName = value => typeof value === 'string' && (value === '-' || value.length > 0 && value.length <= 4096 && !value.startsWith('-') && !controls.test(value));
const badUsage = () => { throw Error('Invalid Ludicrous command. Run hobkin ludicrous --help.'); };

export function parseLudicrousControl(args) {
  const [op, target, ...rest] = args;
  const select = op === 'preflight' || op === 'plan';
  if (!['preflight', 'plan', 'answers', 'go', 'resume', 'stop', 'follow'].includes(op) || !(select ? projectName(target) : validPlanRunId(target))) badUsage();
  const allowed = select ? ['tier', 'idea-file', 'machine'] : op === 'go' ? ['answers-json', 'machine'] : op === 'answers' ? ['answers-json', 'machine'] : [];
  const options = {};
  while (rest.length) {
    const flag = rest.shift();
    if (!flag.startsWith('--')) badUsage();
    const key = flag.slice(2);
    if (Object.hasOwn(options, key)) badUsage();
    if (key === 'json' || key === 'preview' && !['preflight', 'answers', 'follow'].includes(op)) options[key] = true;
    else if (allowed.includes(key)) {
      const value = rest.shift();
      if (!(key === 'tier' ? ['30', '50', '100'].includes(value) : key === 'machine' ? machineName(value) : fileName(value))) badUsage();
      options[key] = value;
    } else badUsage();
  }
  if (select && (!options.tier || !options['idea-file']) || op === 'answers' && !options['answers-json']) badUsage();
  return { op, target, options };
}

// Read bounded ordinary user input only. In particular, do not accidentally read an entire pipe
// or device before applying the public command's payload limit.
async function payloadText(file, limit) {
  if (!file) return null;
  const chunks = [];
  let size = 0;
  const collect = chunk => {
    size += chunk.length;
    if (size > limit) throw Error('Ludicrous input exceeds its size limit.');
    chunks.push(chunk);
  };
  try {
    if (file === '-') {
      for await (const chunk of process.stdin) collect(chunk);
    } else {
      if (!(await lstat(file)).isFile()) throw Error();
      const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > limit) throw Error();
        const buffer = Buffer.alloc(limit + 1);
        let count = 0;
        while (count <= limit) {
          const { bytesRead } = await handle.read(buffer, count, buffer.length - count, count);
          if (!bytesRead) break;
          count += bytesRead;
        }
        collect(buffer.subarray(0, count));
      } finally { await handle.close(); }
    }
    return new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks));
  } catch { throw Error('Could not read bounded Ludicrous input.'); }
}

async function idea(file) {
  const value = (await payloadText(file, 65536))?.replace(/\r\n/g, '\n');
  if (!value?.trim() || value.length > 8192 || controls.test(value.replace(/[\n\t]/g, ''))) badUsage();
  return value.trim();
}

const choiceId = value => validPlanRunId(value) && !Object.hasOwn(Object.prototype, value);
async function selections(file) {
  try {
    const value = file ? JSON.parse(await payloadText(file, 65536)) : {};
    if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 128
      || !Object.entries(value).every(([id, option]) => choiceId(id) && choiceId(option))) badUsage();
    return value;
  } catch { throw Error('Expected bounded answers JSON: an object of exact question IDs to option IDs.'); }
}

const fail = code => { throw Error(`Ludicrous ${code}.${code === 'indeterminate' ? ' Result unknown; do not retry an effect blindly. Read follow or status first.' : ''}`); };
const exact = (body, keys, optional = []) => body && typeof body === 'object' && !Array.isArray(body)
  && keys.every(key => Object.hasOwn(body, key)) && Object.keys(body).every(key => keys.includes(key) || optional.includes(key));
const limitBytes = 1024 * 1024;
async function boundedJson(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let size = 0, text = '';
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return JSON.parse(text + decoder.decode());
      size += value.byteLength;
      if (size > limitBytes) throw Error();
      text += decoder.decode(value, { stream: true });
    }
  } finally { await reader.cancel().catch(() => {}); }
}

async function context(requestedRoot) {
  let home, dataRoot;
  try {
    home = await realpath(requestedRoot);
    if (controls.test(home) || (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration')) throw Error();
    dataRoot = resolveDataRoot(home);
  } catch { fail('unavailable'); }
  let port, token;
  try {
    const client = join(home, 'client');
    const file = join(client, 'host.json');
    const info = await lstat(file);
    if (!(await lstat(client)).isDirectory() || !info.isFile() || info.size > 8192) throw Error();
    ({ port, token } = JSON.parse(await readFile(file, 'utf8')));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token) || home.includes(token) || dataRoot.includes(token)) throw Error();
  } catch { fail('not-running'); }
  const request = async (route, payload, effect = false) => {
    const json = JSON.stringify(payload);
    if (Buffer.byteLength(json) > 65536) badUsage();
    let response, body;
    try {
      response = await fetch(`http://127.0.0.1:${port}/ludicrous/${route}`, {
        method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(effect ? 180000 : 8000),
        headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot), 'content-type': 'application/json' },
        body: json,
      });
      if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw Error(); }
      body = await boundedJson(response);
    } catch (error) {
      if (!effect && ['ECONNREFUSED', 'ConnectionRefused'].includes(error?.code ?? error?.cause?.code)) fail('not-running');
      fail(effect ? 'indeterminate' : 'unavailable');
    }
    return { status: response.status, body };
  };
  return { home, dataRoot, token, request };
}

const phases = ['planning', 'plan-ready', 'building', 'waiting', 'compiling', 'stopped', 'done'];
const tiers = [30, 50, 100];
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);
const ticketId = value => uuid(value) && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const revision = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const invalidReceipt = () => { throw Error('Invalid Ludicrous host receipt.'); };
function receipt({ status, body }, ctx, effect = false) {
  if (exact(body, ['ok', 'code']) && body.ok === false && status >= 400 && status < 600) {
    if (body.code === 'cancelled') fail('declined');
    if (body.code === 'not-found') fail('stale');
    if (['invalid', 'forbidden', 'unauthorized', 'unavailable', 'stale', 'busy'].includes(body.code)) fail(body.code);
    if (body.code === 'unconfirmed') fail(effect ? 'indeterminate' : 'unavailable');
  }
  if (status !== 200 || body?.ok !== true || body.home !== ctx.home || JSON.stringify(body).includes(ctx.token)) fail(effect ? 'indeterminate' : 'unavailable');
  return body;
}
const text = (value, ctx, max = 16384) => typeof value === 'string' && value.length <= max && !controls.test(value.replace(/[\n\t]/g, '')) && !value.includes(ctx.token) && !value.includes(ctx.home) && !value.includes(ctx.dataRoot);
function machineReceipt(value) {
  if (value === null) return null;
  if (!exact(value, ['name', 'workerId', 'pairedAt', 'pairingId']) || !machineName(value.name) || value.name === 'local' || !uuid(value.workerId)
    || typeof value.pairedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value.pairedAt)
    || typeof value.pairingId !== 'string' || !/^[0-9a-f]{64}$/.test(value.pairingId)) invalidReceipt();
  return value;
}
function publishedPlan(value, ctx) {
  if (value === null) return null;
  const id = key => validPlanRunId(key) && text(key, ctx, 256);
  if (!exact(value, ['areas', 'questions']) || !Array.isArray(value.areas) || !value.areas.length || value.areas.length > 24 || !Array.isArray(value.questions) || value.questions.length > 128) invalidReceipt();
  const areas = value.areas;
  if (areas.some(a => !exact(a, ['id', 'name', 'depends', 'summary']) || !id(a.id) || !text(a.name, ctx) || !Array.isArray(a.depends) || a.depends.length > 24 || !a.depends.every(dep => id(dep) && areas.some(other => other.id === dep)) || a.summary !== null && !text(a.summary, ctx))) invalidReceipt();
  const questions = value.questions;
  if (questions.some(q => !exact(q, ['id', 'question', 'options', 'pick', 'why']) || !id(q.id) || !text(q.question, ctx) || !id(q.pick) || q.why !== null && !text(q.why, ctx)
    || !Array.isArray(q.options) || !q.options.length || q.options.length > 64 || !q.options.every(o => exact(o, ['id', 'label']) && id(o.id) && text(o.label, ctx))
    || !q.options.some(o => o.id === q.pick) || new Set(q.options.map(o => o.id)).size !== q.options.length)) invalidReceipt();
  if (new Set(areas.map(a => a.id)).size !== areas.length || new Set(questions.map(q => q.id)).size !== questions.length) invalidReceipt();
  return value;
}
function choices(value, plan) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).length > 128 || !Object.entries(value).every(([question, option]) => plan?.questions.some(q => q.id === question && q.options.some(o => o.id === option)))) invalidReceipt();
  return value;
}
const count = value => Number.isSafeInteger(value) && value >= 0;
function tierAdvice(value, ctx) {
  if (value == null) return null;
  if (!exact(value, ['picked', 'tiers']) || !tiers.includes(value.picked) || !Array.isArray(value.tiers) || value.tiers.length !== tiers.length) invalidReceipt();
  if (value.tiers.some((row, i) => !exact(row, ['agents', 'needsMb', 'fits', 'line', 'risk']) || row.agents !== tiers[i] || !count(row.needsMb)
    || typeof row.fits !== 'boolean' || !text(row.line, ctx, 2048) || row.risk !== null && !text(row.risk, ctx, 2048))) invalidReceipt();
  return value;
}
function activityReceipt(value, ctx) {
  if (value == null) return null;
  const id = key => validPlanRunId(key) && text(key, ctx, 256);
  if (!exact(value, ['running', 'spawned', 'tokens', 'buildingMs', 'areas', 'history']) || ![value.running, value.spawned, value.tokens, value.buildingMs].every(count)
    || !Array.isArray(value.areas) || value.areas.length > 24 || !Array.isArray(value.history) || value.history.length > 1440) invalidReceipt();
  const { areas, history } = value;
  if (areas.some(row => !exact(row, ['id', 'name', 'depends', 'open', 'done', 'steps', 'agents', 'leader']) || !id(row.id) || !text(row.name, ctx)
    || !Array.isArray(row.depends) || row.depends.length > 24 || !row.depends.every(dep => id(dep) && areas.some(area => area?.id === dep))
    || ![row.open, row.done, row.leader].every(v => typeof v === 'boolean') || !count(row.agents)
    || !exact(row.steps, ['done', 'total']) || !count(row.steps.done) || !count(row.steps.total) || row.steps.done > row.steps.total)
    || new Set(areas.map(row => row.id)).size !== areas.length) invalidReceipt();
  if (history.some(row => !exact(row, ['at', 'running', 'spawned']) || typeof row.at !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(row.at)
    || !Number.isFinite(Date.parse(row.at)) || !count(row.running) || !count(row.spawned))) invalidReceipt();
  return value;
}
function previewReceipt(body, ctx, action, input) {
  if (!exact(body, ['ok', 'home', 'ticket', 'action', 'project', 'run', 'tier', 'revision', 'phase', 'machine', 'plan', 'selected', 'defaults'], action === 'plan' ? ['advice'] : []) || body.action !== action
    || !ticketId(body.ticket) || !projectName(body.project) || !text(body.project, ctx) || body.run !== null && (!validPlanRunId(body.run) || !text(body.run, ctx))
    || !tiers.includes(body.tier) || !revision(body.revision) || body.phase !== null && !phases.includes(body.phase)
    || (action === 'plan' ? body.project !== input.project || body.tier !== input.tier || !(body.phase === null && body.run === null || body.phase === 'stopped' && body.run !== null)
      : body.run !== input.run || (action === 'go' ? body.phase !== 'plan-ready' : action === 'resume' ? body.phase !== 'stopped' : !['planning', 'plan-ready', 'building', 'waiting'].includes(body.phase)))) invalidReceipt();
  const machine = machineReceipt(body.machine);
  if (input.machine !== undefined && (machine?.name ?? 'local') !== input.machine) invalidReceipt();
  const plan = publishedPlan(body.plan, ctx);
  const selected = choices(body.selected, plan), defaults = choices(body.defaults, plan);
  if (input.answers && (Object.keys(input.answers).length !== Object.keys(selected).length || !Object.entries(input.answers).every(([q, o]) => selected[q] === o))) invalidReceipt();
  if (['go', 'resume'].includes(action) ? !plan || plan.questions.some(q => !choiceId(q.id) || !q.options.every(o => choiceId(o.id)) || (Object.hasOwn(selected, q.id) ? Object.hasOwn(defaults, q.id) : defaults[q.id] !== q.pick))
    : plan !== null || Object.keys(selected).length || Object.keys(defaults).length) invalidReceipt();
  const advice = action === 'plan' ? { advice: tierAdvice(body.advice, ctx) } : {};
  return { ticket: body.ticket, public: { status: 'preview', approvalVerified: false, action, project: body.project, run: body.run, phase: body.phase, tier: body.tier, revision: body.revision, machine, plan, selected, defaults, ...advice } };
}
function followReceipt(body, ctx, run) {
  if (!exact(body, ['ok', 'home', 'run', 'project', 'phase', 'round', 'tier', 'planned', 'pr', 'packetWorkers'], ['activity']) || body.run !== run || !text(run, ctx) || !projectName(body.project) || !text(body.project, ctx)
    || !phases.includes(body.phase) || !tiers.includes(body.tier) || typeof body.planned !== 'boolean' || !(body.round === null || body.round === 'answers' || Number.isInteger(body.round) && body.round >= 1 && body.round <= 4)) invalidReceipt();
  const { pr, packetWorkers } = body;
  if (pr !== null) {
    if (!exact(pr, ['url', 'draft']) || !text(pr.url, ctx, 2048) || typeof pr.draft !== 'boolean' || !/^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]*$/.test(pr.url)) invalidReceipt();
    const url = new URL(pr.url);
    if (url.username || url.password || url.search || url.hash) invalidReceipt();
  }
  if (packetWorkers !== null && (!exact(packetWorkers, ['queued', 'running', 'unknown']) || !Object.values(packetWorkers).every(n => Number.isSafeInteger(n) && n >= 0))) invalidReceipt();
  return { status: 'live', run, project: body.project, phase: body.phase, round: body.round, tier: body.tier, planned: body.planned, pr, packetWorkers, activity: activityReceipt(body.activity, ctx) };
}
function effectReceipt(body, ctx, preview) {
  const { action, project, run } = preview;
  const expectedPhase = { plan: ['planning'], go: ['planning', 'building'], resume: ['planning', 'building'], stop: ['stopped', 'compiling'] };
  if (!exact(body, ['ok', 'home', 'action', 'project', 'run', 'phase']) || body.action !== action || body.project !== project || !validPlanRunId(body.run) || !text(body.run, ctx)
    || run !== null && body.run !== run || !expectedPhase[action].includes(body.phase)) fail('indeterminate');
  return { ...preview, status: 'accepted', approvalVerified: true, approvalScope: action, run: body.run, phase: body.phase };
}
function format(result) {
  const lines = [`Ludicrous ${result.action ? `${result.action}: ` : ''}${result.status}`, `Project: ${result.project}`, `Run: ${result.run ?? '(none yet)'}`, `Phase: ${result.phase ?? '(not started)'}`, `Tier: ${result.tier} agents`];
  if (result.revision) lines.push(`Exact head: ${result.revision}`, `${result.action === 'plan' ? 'Packet worker preference only (no grant)' : 'Packet worker destination'}: ${result.machine?.name ?? 'local'}${result.machine ? ` (${result.machine.workerId}, pairing ${result.machine.pairingId})` : ''}`, 'Planners and the conductor remain on this Mac.');
  if (result.action === 'plan') {
    if (result.advice) {
      const row = result.advice.tiers.find(tier => tier.agents === result.tier);
      lines.push(`Local machine suggests ${result.advice.picked} agents; selected tier needs ${row.needsMb} MB and ${row.fits ? 'fits' : 'does not fit'}.`, row.line.replace(/[\n\t]/g, ' '));
      if (row.risk) lines.push(row.risk.replace(/[\n\t]/g, ' '));
    } else lines.push('Selected tier advice unavailable from the live host.');
  }
  if (result.status === 'preview') lines.push('Preview only; no human approval verified.');
  if (result.status === 'accepted') lines.push(`Native confirmation accepted for ${result.approvalScope} only; read follow for the current result.`);
  if (result.action === 'plan') lines.push('This is not Go approval. Planning uses five planners for four rounds; it never starts packet workers.');
  if (result.action === 'stop' && result.phase === 'compiling') lines.push('Stop is compiling; completion, preserved patches and PR are not yet verified.');
  if (result.plan) {
    lines.push('Areas:');
    const prose = value => value.replace(/[\n\t]/g, ' ');
    for (const area of result.plan.areas) {
      lines.push(`  ${area.id}: ${prose(area.name)}${area.depends.length ? ` (depends on: ${area.depends.join(', ')})` : ''}`);
      if (area.summary) lines.push(`    ${prose(area.summary)}`);
    }
    lines.push('Questions:');
    for (const q of result.plan.questions) lines.push(`  ${q.id}: ${q.question.replace(/[\n\t]/g, ' ')}`, ...q.options.map(o => `    ${o.id}: ${o.label.replace(/[\n\t]/g, ' ')}${result.selected[q.id] === o.id ? ' (selected)' : result.defaults[q.id] === o.id ? ' (omitted; planner default)' : ''}`));
  }
  if (result.round !== null && result.round !== undefined) lines.push(`Round: ${result.round}`);
  if (result.packetWorkers) lines.push(`Packet workers: ${result.packetWorkers.queued} queued; ${result.packetWorkers.running} running; ${result.packetWorkers.unknown} unknown`);
  if (result.activity) {
    const a = result.activity;
    lines.push(`Activity: ${a.running} running; ${a.spawned} spawned; ${a.tokens} tokens; ${a.buildingMs} ms building`, 'Area progress:');
    for (const row of a.areas) lines.push(`  ${row.id}: ${row.name.replace(/[\n\t]/g, ' ')} — ${row.steps.done}/${row.steps.total} steps; ${row.agents} agents${row.leader ? ' + leader' : ''}${row.done ? '; done' : ''}`);
    lines.push(`History: ${a.history.length} published points (use --json for chart data).`);
  } else if (result.status === 'live') lines.push('Activity metrics unavailable from the live host.');
  if (result.pr) lines.push(`Pull request${result.pr.draft ? ' (draft)' : ''}: ${result.pr.url}`);
  return lines.join('\n') + '\n';
}

export async function runLudicrousControl(root, args) {
  const { op, target, options } = parseLudicrousControl(args);
  const machine = options.machine ?? (['preflight', 'plan', 'go', 'answers'].includes(op) ? 'local' : undefined);
  const select = op === 'preflight' || op === 'plan';
  // These inputs are only read after every command-line option has been validated.
  const input = select ? { project: target, idea: await idea(options['idea-file']), tier: Number(options.tier), ...(machine && machine !== 'local' ? { machine } : {}) }
    : { run: target, ...(['answers','go'].includes(op) ? { answers: await selections(options['answers-json']), ...(machine && machine !== 'local' ? { machine } : {}) } : {}) };
  const ctx = await context(root);
  const show = result => options.json ? `${JSON.stringify(result, null, 2)}\n` : format(result);
  if (op === 'follow') return show(followReceipt(receipt(await ctx.request('follow', input), ctx), ctx, target));
  const action = select ? 'plan' : op === 'answers' ? 'go' : op;
  const route = select ? 'preflight' : action === 'go' ? 'answers' : op;
  const preview = previewReceipt(receipt(await ctx.request(route, input), ctx), ctx, action, { ...input, ...(machine ? { machine } : {}) });
  if (op === 'preflight' || op === 'answers' || options.preview) return show(preview.public);
  const apply = action === 'plan' ? 'plan/start' : action;
  const request = { ...(select ? { project: target } : { run: target }), ticket: preview.ticket };
  const applied = effectReceipt(receipt(await ctx.request(apply, request, true), ctx, true), ctx, preview.public);
  return show(applied);
}
