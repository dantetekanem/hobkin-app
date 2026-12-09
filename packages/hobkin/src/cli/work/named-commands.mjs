import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from '../migration/admission.mjs';

export const NAMED_WORK_HELP = `Live Work (exact keys; add --preview to changes; may need confirmation):
  discovery list|inspect SLUG, discovery take|skip SLUG [--preview]
  issues SLUG off|labeled|all [--preview]
  queue --details [--project SLUG], queue-row ROW  full queue and exact row
  start-now ROW, trigger|later|back --row ROW, cancel --run ID
  workload show, workload set KEY VALUE  current holds, forecast and settings
    agents (1-100), dailyTokens (fresh tokens), changesADay (N|unlimited)
    hours (HH:MM-HH:MM|always), autoPick, shipFirst, reviewOnFinish (on|off)
    shipFirstAt (N), reviewPulls (none|mine|waiting|both)
  allow --request-at ISO yes|no          answer the observed workload request
`;

export function isNamedWork([verb, ...args]) {
  return ['queue-row', 'start-now', 'workload', 'discovery', 'issues'].includes(verb)
    || verb === 'queue' && args.includes('--details')
    || ['trigger', 'run', 'later', 'back'].includes(verb) && args.includes('--row')
    || verb === 'cancel' && args.includes('--run')
    || verb === 'allow' && args.includes('--request-at');
}

const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;
const text = (value, max = 512) => typeof value === 'string' && value.length <= max && !controls.test(value);
const id = value => text(value, 256) && !!value && !/[\s]/.test(value) && !value.startsWith('-');
const selector = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,255}$/.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const positive = value => count(value) && value > 0;
const iso = value => text(value, 40) && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?Z$/.test(value) && Number.isFinite(Date.parse(value));
const clock = value => typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(value);
const hours = value => value === null || value && clock(value.from) && clock(value.to) && value.from !== value.to;
const invalid = () => { throw Error('Invalid live Work command. Run hobkin work help.'); };

const switchValue = value => value === 'on' ? true : value === 'off' ? false : invalid();
const numberValue = value => /^\d+$/.test(value) && positive(Number(value)) ? Number(value) : invalid();
const pulls = value => ['none', 'mine', 'waiting', 'both'].includes(value);
function settingValue(setting, value) {
  switch (setting) {
    case 'agents': { const n = numberValue(value); if (n > 100) invalid(); return n; }
    case 'dailyTokens': case 'shipFirstAt': return numberValue(value);
    case 'changesADay': return ['unlimited', 'none'].includes(value) ? null : numberValue(value);
    case 'hours': {
      if (value === 'always') return null;
      const [from, to, ...rest] = value.split('-');
      if (rest.length || !hours({ from, to })) invalid();
      return { from, to };
    }
    case 'autoPick': case 'shipFirst': case 'reviewOnFinish': return switchValue(value);
    case 'reviewPulls': if (!pulls(value)) invalid(); return value;
    default: invalid();
  }
}

export function parseNamedWork([verb, ...words]) {
  if (verb === 'discovery' && words.length === 1 && words[0] === 'list') return {read:'discovery'};
  if (verb === 'discovery' && words.length === 2 && words[0] === 'inspect' && selector(words[1])) return {read:'discovery', project:words[1]};
  if (verb === 'queue') {
    if (words.shift() !== '--details') invalid();
    if (!words.length) return { read: 'queue' };
    if (words.length !== 2 || words[0] !== '--project' || !id(words[1])) invalid();
    return { read: 'queue', project: words[1] };
  }
  if (verb === 'queue-row') {
    if (words.length !== 1 || !id(words[0])) invalid();
    return { read: 'queue', row: words[0] };
  }
  if (verb === 'workload' && words.length === 1 && words[0] === 'show') return { read: 'workload' };
  const preview = words.at(-1) === '--preview';
  if (preview) words.pop();
  let action;
  if (verb === 'discovery' || verb === 'issues') {
    const [project,value] = verb === 'discovery' ? [...words].reverse() : words;
    if (words.length !== 2 || !selector(project) || !(verb === 'issues' ? ['off','labeled','all'] : ['take','skip']).includes(value)) invalid();
    action = {action:verb === 'issues' ? 'issues' : 'proposal',project,value};
  } else if (verb === 'workload') {
    const [op, setting, value] = words;
    if (words.length !== 3 || op !== 'set') invalid();
    action = { action: 'workload', setting, value: settingValue(setting, value) };
  } else if (verb === 'allow') {
    const [flag, requestAt, answer] = words;
    if (words.length !== 3 || flag !== '--request-at' || !iso(requestAt) || !/\.\d{3}Z$/.test(requestAt) || !['yes', 'no'].includes(answer)) invalid();
    action = { action: 'allow', requestAt, accept: answer === 'yes' };
  } else if (verb === 'cancel') {
    if (words.length !== 2 || words[0] !== '--run' || !selector(words[1])) invalid();
    action = { action: 'cancel', run: words[1] };
  } else {
    const op = { 'start-now': 'start-now', trigger: 'run-next', run: 'run-next', later: 'skip', back: 'back' }[verb];
    if (!op || (verb !== 'start-now' && words.shift() !== '--row') || words.length !== 1 || !selector(words[0])) invalid();
    action = { action: op, row: words[0] };
  }
  return { action, preview };
}

export async function hostContext(root) {
  let home;
  try {
    home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error();
    resolveDataRoot(home);
  } catch { throw Error('Could not resolve the selected verified Hobkin home.'); }
  let address;
  try { address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8')); }
  catch { throw Error('Hobkin is not running in the selected home, or its host address is invalid.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  const request = async (path, payload) => {
    const effect = !!payload && !payload.preview;
    const uncertain = 'Work control result unconfirmed; inspect current state. No retry was made.';
    const signal = AbortSignal.timeout(effect ? 75000 : 8000);
    let response, body;
    try {
      response = await fetch(`http://127.0.0.1:${port}${path}`, {
        method: payload ? 'POST' : 'GET', redirect: 'manual', signal,
        headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), ...(payload ? { 'content-type': 'application/json' } : {}) },
        ...(payload ? { body: JSON.stringify(payload) } : {}),
      });
      if (!response.ok) {
        if (response.status >= 300 && response.status < 400) throw Error();
      }
      if (!response.body) throw Error();
      let size = 0;
      const chunks = [];
      for await (const chunk of response.body) {
        size += chunk.length;
        if (size > 4 * 1024 * 1024) throw Error();
        chunks.push(chunk);
      }
      body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    } catch { throw Error(effect ? uncertain : 'Work operation unavailable or invalid receipt.'); }
    if (body?.ok === false || !response.ok) {
      const code = body?.error?.code;
      if (['invalid', 'forbidden', 'unauthorized', 'unavailable', 'unsupported', 'stale', 'cancelled', 'busy', 'unconfirmed', 'awaiting-user', 'indeterminate'].includes(code)) throw Error(`Work operation ${code}. ${effect ? 'Inspect current state; no retry was made.' : ''}`.trim());
      if (response.status === 404) throw Error('Work operation or exact selector unavailable on the live host.');
      if (response.status === 409 && !payload) throw Error('Work read stale or the selected home changed; inspect again.');
      throw Error(effect ? uncertain : `Work operation unavailable (HTTP ${response.status}).`);
    }
    if (body?.ok !== true || body.home !== home || typeof body.home !== 'string' || JSON.stringify(body).includes(token)) throw Error(effect ? uncertain : 'Invalid Work receipt.');
    return body;
  };
  return { home, request };
}

const bad = () => { throw Error('Invalid Work receipt.'); };
function base(body) {
  if (!id(body.epoch) || typeof body.enabled !== 'boolean') bad();
  return { ok: true, home: body.home, epoch: body.epoch, enabled: body.enabled };
}
const nullable = (value, check) => value === null || check(value);
const bool = value => typeof value === 'boolean';
const line = value => text(value, 4096);
const shape = (obj, fields) => {
  if (!obj || Array.isArray(obj) || typeof obj !== 'object') bad();
  const result = {};
  for (const [key, check] of Object.entries(fields)) {
    if (!check(obj[key])) bad();
    result[key] = obj[key];
  }
  return result;
};
const lineOrNull = value => nullable(value, line);
const idOrNull = value => nullable(value, id);
const countOrNull = value => nullable(value, count);
const actions = value => Array.isArray(value) && value.length <= 4 && new Set(value).size === value.length && value.every(action => ['now', 'run', 'skip', 'back'].includes(action));
function rowReceipt(value) {
  const fields = { key: id, kind: id, slug: idOrNull, project: line, item: idOrNull, title: line, grade: grade => nullable(grade, v => ['P0','P1','P2','P3'].includes(v)), why: lineOrNull, waiting: lineOrNull, skipped: bool, picked: bool, tokens: countOrNull, paused: bool, actions, pr: lineOrNull };
  const row = shape(value, fields);
  row.issue = value.issue === null ? null : shape(value.issue, { repo: id, number: positive, url: line });
  return row;
}
function queueReceipt(body, project, key) {
  const result = base(body);
  if (body.project !== (project ?? null) || !Array.isArray(body.rows) || !Array.isArray(body.projects) || !Array.isArray(body.previewKeys) || !count(body.queued) || body.response !== null) bad();
  const rows = body.rows.map(rowReceipt), projects = body.projects.map(value => shape(value, { slug: id, name: line, paused: bool }));
  const keys = new Set(rows.map(row => row.key));
  if (keys.size !== rows.length || new Set(projects.map(p => p.slug)).size !== projects.length || new Set(body.previewKeys).size !== body.previewKeys.length || !body.previewKeys.every(key => keys.has(key)) || rows.filter(row => !row.skipped).length !== body.queued || project && rows.some(row => row.slug !== project)) bad();
  if (key) {
    const row = rows.find(row => row.key === key);
    if (!row) throw Error('Exact Work queue row not found.');
    return { ...result, row };
  }
  return { ...result, project: body.project, queued: body.queued, previewKeys: body.previewKeys, projects, response: null, rows };
}

function workloadReceipt(body) {
  const result = { ...base(body), ...shape(body, { agents: count, agentsAllowed: count, maxAgents: count, agentsHeld: lineOrNull, dailyTokens: countOrNull, tokensToday: countOrNull, held: lineOrNull, forecast: lineOrNull }) };
  for (const [key, fields] of Object.entries({
    workload: { agents: positive, autoPick: bool, changesADay: v => nullable(v, positive), dailyTokens: positive, hours, shipFirst: bool, shipFirstAt: positive, reviewOnFinish: bool, reviewPulls: pulls },
    holding: { kind: id, until: v => nullable(v, iso), line },
    outlook: { startedToday: count, moreToday: count, nextAt: v => nullable(v, iso) },
    allowance: { at: iso, limit: count, proposed: count, used: count },
  })) if (Object.hasOwn(body, key)) {
    result[key] = body[key] === null ? null : shape(body[key], fields);
    if (key === 'workload' && result[key]?.hours) result[key].hours = shape(result[key].hours, { from: clock, to: clock });
  }
  return result;
}

function controlReceipt(body, action, preview) {
  const fail = () => { throw Error(preview ? 'Invalid Work preview receipt.' : 'Invalid Work control receipt. Inspect current state; no retry was made.'); };
  const statuses = {
    'start-now': ['started', 'held', 'queued'], 'run-next': ['queued', 'held'], skip: ['updated'], back: ['updated'], cancel: ['cancel-requested'], workload: ['updated'], allow: ['updated'], proposal:['updated'], issues:['updated'],
  };
  if (body.preview !== preview || body.action !== action.action || !selector(body.generation) || !(preview ? body.status === 'preview' : statuses[action.action].includes(body.status))) fail();
  if (body.reason !== undefined && !line(body.reason) || body.status === 'held' && !body.reason?.trim() || body.startedId !== undefined && !selector(body.startedId) || (body.status === 'started') !== Boolean(body.startedId)) fail();
  if (['proposal','issues'].includes(action.action)) {
    const p=body.project;
    if (!p || Object.keys(p).length!==6 || p.slug!==action.project || !line(p.name) || !nullable(p.path,line) || !nullable(p.remote,line) || !['chosen','proposed','skipped','dropped'].includes(p.state) || !['off','labeled','all'].includes(p.issues) || (action.action==='issues' && (p.state!=='chosen'||!preview&&p.issues!==action.value)) || (action.action==='proposal'&&!preview&&p.state!==(action.value==='take'?'chosen':'skipped'))) fail();
  } else if (body.project!==undefined) fail();
  return { ...(body.project ? {project:body.project} : {}), ok: true, home: body.home, action: action.action, status: body.status, preview, generation: body.generation, ...(body.reason === undefined ? {} : { reason: body.reason }), ...(body.startedId === undefined ? {} : { startedId: body.startedId }) };
}

/** One preview followed by one effect, bound to the exact observed state. Never repeat a mutation on transport failure. */
export async function runNamedWork(root, args) {
  const command = parseNamedWork(args);
  const ctx = await hostContext(root);
  if (command.read === 'discovery') {
    const result = await ctx.request('/work/discovery');
    if (!Array.isArray(result.projects) || typeof result.enabled!=='boolean' || !id(result.epoch) || new Set(result.projects.map(row=>row.slug)).size!==result.projects.length || result.projects.some(row=>!row||Object.keys(row).length!==7||!selector(row.slug)||!line(row.name)||!nullable(row.path,line)||!nullable(row.remote,line)||!['proposed','skipped','dropped'].includes(row.state)||!line(row.level)||!nullable(row.summary,line))) bad();
    if (command.project) { const row = result.projects.filter(row => row.slug === command.project); if (row.length !== 1) throw Error('No exact discovery project.'); return {...result, projects:row}; }
    return result;
  }
  if (command.read === 'queue') {
    const query = command.project ? `?project=${encodeURIComponent(command.project)}` : '';
    return queueReceipt(await ctx.request(`/work/queue${query}`), command.project, command.row);
  }
  if (command.read === 'workload') return workloadReceipt(await ctx.request('/work/workload'));
  const { action, preview } = command;
  const observed = controlReceipt(await ctx.request('/work/control', { v: 1, ...action, preview: true }), action, true);
  if (preview) return { ...observed, requested: action };
  const applied = controlReceipt(await ctx.request('/work/control', { v: 1, ...action, preview: false, generation: observed.generation }), action, false);
  if (applied.generation !== observed.generation) throw Error('Work control generation mismatch. Inspect current state; no retry was made.');
  return { ...applied, requested: action };
}
