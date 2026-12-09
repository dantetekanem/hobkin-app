import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';
import { runUiDrive } from './ui-drive.mjs';

// Public GitHub journeys name existing integration objects, never a gh command or a raw window control.
export const GITHUB_COMMAND_HELP = `  integrations github list [--tab pulls|issues] [--project SLUG] [--order newest|oldest]  inspect GitHub's published lists (no refresh)
  integrations github refresh [--json]  explicitly re-read GitHub through the running integration host
  integrations github pull show|open|review|start|retry REPO NUMBER --head SHA  inspect an exact pull request, or get its verified URL/review/preparation handoff
  integrations github issue show|open|queue|follow-up|close REPO NUMBER [--reason completed|not-planned] [--preview]  inspect, preview, or request confirmed issue Work/close actions
  open integration github  open the admitted integration screen without targeting a tab or row
  open integration github --tab pulls|issues [--project SLUG] [--order newest|oldest]  select a live GitHub list (defaults: All, newest)
  GitHub commands accept --json and --home directory. Mutating issue actions require independent native confirmation; never use gh to bypass it.
`;
const repo = /^[A-Za-z0-9][A-Za-z0-9_.-]*\/[A-Za-z0-9_.-]+$/;
const slug = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/;
const head = /^[a-f0-9]{40}$/;
const tab = value => value === 'pulls' || value === 'issues';
const order = value => value === 'newest' || value === 'oldest';
const reason = value => value === 'completed' || value === 'not-planned';

export const isGitHubOpen = args => args[0] === 'integration' && args[1] === 'github' && args.some(word => ['--tab', '--project', '--order'].includes(word));
export const isGitHubCommand = args => args[0] === 'github';

/** A closed grammar for public named operations. It does not execute them or infer a repository from the current view. */
export function parseGitHubCommand(command, args) {
  const invalid = () => { throw Error('Invalid GitHub command. Run hobkin integrations github --help.'); };
  const words = [...args];
  const opening = command === 'open';
  if (opening && words.shift() !== 'integration' || words.shift() !== 'github') invalid();
  if (words.length === 1 && ['help', '-h', '--help'].includes(words[0])) return { help: true };
  const kind = opening ? 'lists' : words.shift();
  const action = opening ? 'open' : kind === 'pull' || kind === 'issue' ? words.shift() : kind;
  const query = {};
  let json = false, preview = false;
  if (kind === 'pull' || kind === 'issue') {
    if (!(kind === 'pull' ? ['show', 'open', 'review', 'start', 'retry'] : ['show', 'open', 'queue', 'follow-up', 'close']).includes(action)) invalid();
    query.repo = words.shift();
    const number = words.shift();
    if (!query.repo || query.repo.length > 200 || !repo.test(query.repo) || query.repo.includes('..') || query.repo.endsWith('/.') || !/^[1-9][0-9]{0,9}$/.test(number ?? '') || Number(number) > 1_000_000_000) invalid();
    query.number = Number(number);
  } else if (!(opening || ['list', 'refresh'].includes(kind))) invalid();
  while (words.length) {
    const flag = words.shift();
    if (flag === '--json' && !json) { json = true; continue; }
    if (flag === '--preview' && !preview && kind === 'issue' && ['queue', 'follow-up', 'close'].includes(action)) { preview = true; continue; }
    const value = words.shift();
    if (kind === 'pull' && flag === '--head' && !query.head && head.test(value ?? '')) query.head = value;
    else if (kind === 'issue' && action === 'close' && flag === '--reason' && !query.reason && reason(value)) query.reason = value;
    else if (kind !== 'pull' && kind !== 'issue' && flag === '--tab' && !query.tab && tab(value)) query.tab = value;
    else if (kind !== 'pull' && kind !== 'issue' && flag === '--project' && !query.project && slug.test(value ?? '')) query.project = value;
    else if (kind !== 'pull' && kind !== 'issue' && flag === '--order' && !query.order && order(value)) query.order = value;
    else invalid();
  }
  if (kind === 'pull' && !query.head || opening && !query.tab) invalid();
  if (kind === 'issue' && action === 'close') query.reason ??= 'completed';
  if (kind !== 'pull' && kind !== 'issue') query.tab ??= 'pulls';
  const contribution = query.tab === 'issues' || kind === 'issue' ? 'github.issues.v1' : 'github.pulls.v1';
  return { kind, action, contribution, query, json, ...(preview ? { preview } : {}) };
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
  return { home, dataRoot, port, token };
}

const invalidReceipt = () => { throw Error('Invalid GitHub collection receipt from Hobkin host.'); };
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const shaped = (value, required, optional = []) => record(value) && required.every(key => Object.hasOwn(value, key)) && Object.keys(value).every(key => required.includes(key) || optional.includes(key));
const text = value => typeof value === 'string' && value.length <= 8192 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const nullable = check => value => value === null || check(value);
const one = (...values) => value => values.includes(value);
const boolean = value => typeof value === 'boolean';
const integer = value => Number.isSafeInteger(value) && value >= 0;
const numberId = value => integer(value) && value > 0 && value <= 1_000_000_000;
const bounded = (value, check, max = 200) => Array.isArray(value) && value.length <= max && value.every(check);
const isRepo = value => text(value) && value.length <= 200 && repo.test(value) && !value.includes('..');
const sha = value => text(value) && head.test(value);
const urlFor = (row, kind) => row.url === null || (isRepo(row.repo) && numberId(row.number) && text(row.url) && row.url.toLowerCase() === `https://github.com/${row.repo.toLowerCase()}/${kind}/${row.number}`);
const isPull = row => shaped(row, ['repo', 'number', 'head', 'title', 'url', 'reviewId', 'ai', 'aiOnly', 'reviewHead', 'size'], ['updatedAt', 'review', 'checks', 'draft'])
  && text(row.repo) && nullable(numberId)(row.number) && nullable(sha)(row.head) && text(row.title) && urlFor(row, 'pull')
  && (row.reviewId === null || (isRepo(row.repo) && numberId(row.number) && row.head && row.reviewId === `pr:${row.repo.toLowerCase()}/${row.number}`))
  && one('none', 'unavailable', 'running', 'waits', 'ready', 'failed')(row.ai) && boolean(row.aiOnly) && nullable(sha)(row.reviewHead)
  && (row.size === null || shaped(row.size, ['added', 'removed', 'files']) && Object.values(row.size).every(integer))
  && (row.aiOnly ? !['updatedAt', 'review', 'checks', 'draft'].some(key => Object.hasOwn(row, key)) : text(row.updatedAt) && one('approved','changes-requested','waiting','none')(row.review) && one('passing','failing','pending','none')(row.checks) && boolean(row.draft));
const place = value => shaped(value, ['id','layer','of','name','below','base']) && text(value.id) && numberId(value.layer) && numberId(value.of) && value.layer <= value.of && nullable(text)(value.name) && nullable(text)(value.below) && nullable(text)(value.base);
const elsewhere = value => shaped(value, ['layer','list']) && numberId(value.layer) && one('requested','mine','reviewed')(value.list);
const unit = row => record(row) && text(row.key) && bounded(row.elsewhere, elsewhere) && (row.kind === 'pull'
  ? shaped(row, ['kind','key','entry','place','elsewhere']) && isPull(row.entry) && nullable(place)(row.place)
  : row.kind === 'stack' && shaped(row, ['kind','key','id','of','base','layers','elsewhere']) && text(row.id) && numberId(row.of) && nullable(text)(row.base) && bounded(row.layers, layer => shaped(layer, ['entry','place','under']) && isPull(layer.entry) && place(layer.place) && nullable(numberId)(layer.under)));
const issueWork = row => shaped(row, ['slug','project','item','state','deploy','pr']) && ['slug','project','item','state'].every(key => text(row[key])) && nullable(text)(row.deploy) && (row.pr === null || text(row.pr) && /^https:\/\/github\.com\/[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+\/pull\/[1-9][0-9]{0,9}$/.test(row.pr));
const issuePlace = value => value?.on === 'card' ? shaped(value, ['on','group']) && one('left','needs','merge','refresh')(value.group) : shaped(value, ['on']) && one('queue','merging')(value.on);
const issue = row => shaped(row, ['repo','number','title','url','labels','updatedAt','authored','assigned','work','place','actions','close'])
  && isRepo(row.repo) && numberId(row.number) && text(row.title) && urlFor(row, 'issues') && bounded(row.labels, text) && text(row.updatedAt) && boolean(row.authored) && boolean(row.assigned)
  && nullable(issueWork)(row.work) && nullable(issuePlace)(row.place) && bounded(row.actions, one('add','again','work','pr','github','close'), 6) && new Set(row.actions).size === row.actions.length
  && shaped(row.close, ['reasons','warning']) && JSON.stringify(row.close.reasons) === '["completed","not-planned"]' && nullable(text)(row.close.warning);
const project = row => shaped(row, ['slug','label','repo','count']) && nullable(text)(row.slug) && text(row.label) && nullable(isRepo)(row.repo) && integer(row.count);

function validateCollection(data, request) {
  const pulls = request.contribution === 'github.pulls.v1';
  const single = request.action === 'show';
  const field = single ? pulls ? 'pull' : 'issue' : pulls ? 'pulls' : 'issues';
  if (!shaped(data, ['id','connection','sample','refreshing','error','refreshedAt','more','reviewError','projects','project','order',field]) || data.id !== request.contribution
    || !one('connected','unknown','missing','signed-out')(data.connection) || !boolean(data.sample) || !boolean(data.refreshing)
    || !nullable(text)(data.error) || !nullable(text)(data.reviewError) || !nullable(text)(data.refreshedAt)
    || !shaped(data.more, ['reviews','pulls','issues']) || !Object.values(data.more).every(boolean) || !bounded(data.projects, project, 500)
    || data.project !== (request.query.project ?? null) || data.order !== (request.query.order ?? 'newest')) invalidReceipt();
  if (single) {
    const row = data[field];
    if (!(pulls ? isPull(row) : issue(row)) || row.repo.toLowerCase() !== request.query.repo.toLowerCase() || row.number !== request.query.number || row.url === null || (pulls && (row.head !== request.query.head || row.reviewId === null))) invalidReceipt();
  } else if (pulls) {
    if (!shaped(data.pulls, ['requested','mine','reviewed']) || !Object.values(data.pulls).every(rows => bounded(rows, unit))) invalidReceipt();
  } else if (!bounded(data.issues, issue)) invalidReceipt();
}

/** Inspect only the named read-only bundled collections. Transport is injectable for isolated local fixtures. */
export async function readGitHubCollection(root, request, { fetchRequest = fetch, resolveContext = context } = {}) {
  const { action, contribution, query } = request;
  if (action !== 'list' && action !== 'show') throw Error('GitHub collection reads do not perform this operation.');
  const pulls = contribution === 'github.pulls.v1';
  if (!pulls && contribution !== 'github.issues.v1') throw Error('Invalid GitHub collection.');
  const valid = action === 'list'
    ? shaped(query, ['tab'], ['project', 'order']) && query.tab === (pulls ? 'pulls' : 'issues') && (query.project === undefined || slug.test(query.project)) && (query.order === undefined || order(query.order))
    : shaped(query, pulls ? ['repo', 'number', 'head'] : ['repo', 'number']) && isRepo(query.repo) && numberId(query.number) && (!pulls || sha(query.head));
  if (!valid) throw Error('Invalid GitHub collection selector.');
  const { home, dataRoot, port, token } = await resolveContext(root);
  const { tab: _tab, ...selector } = query;
  let body;
  try {
    const response = await fetchRequest(`http://127.0.0.1:${port}/integrations/collections/read`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot) },
      body: JSON.stringify({ v: 1, integration: 'github', collection: contribution, query: { op: action, ...selector } }),
    });
    if (!response.ok) throw Error();
    if (!response.body) throw Error();
    let bytes = 0;
    const chunks = [];
    for await (const chunk of response.body) {
      bytes += chunk.length;
      if (bytes > 1_048_576) throw Error();
      chunks.push(chunk);
    }
    body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch { throw Error('GitHub collection unavailable in the selected host.'); }
  if (!shaped(body, ['ok', 'home', 'integration', 'collection', 'data']) || body.ok !== true || body.home !== home || body.integration !== 'github' || body.collection !== contribution || !record(body.data) || JSON.stringify(body).includes(token)) invalidReceipt();
  validateCollection(body.data, request);
  return body;
}

async function runGitHubOperatorAction(root, request, { fetchRequest = fetch, resolveContext = context } = {}) {
  const { home, dataRoot, port, token } = await resolveContext(root);
  const payload = request.kind === 'refresh'
    ? { v: 1, action: 'refresh' }
    : request.kind === 'pull'
      ? { v: 1, action: 'pull', op: request.action, repo: request.query.repo, number: request.query.number, head: request.query.head }
      : { v: 1, action: 'issue', op: request.action, repo: request.query.repo, number: request.query.number, ...(request.query.reason ? { reason: request.query.reason } : {}), ...(request.preview ? { preview: true } : {}) };
  const mutating = request.kind === 'issue' && ['queue', 'follow-up', 'close'].includes(request.action) && !request.preview;
  let response, body;
  try {
    response = await fetchRequest(`http://127.0.0.1:${port}/integrations/github/action`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(mutating ? 180000 : 15000),
      headers: { 'content-type': 'application/json', authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home), 'X-Hobkin-Data-Root': encodeURIComponent(dataRoot) },
      body: JSON.stringify(payload),
    });
    if (response.status >= 300 && response.status < 400) throw Error();
    const chunks = []; let bytes = 0;
    for await (const chunk of response.body ?? []) {
      bytes += chunk.length;
      if (bytes > 262_144) throw Error();
      chunks.push(chunk);
    }
    body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8')) : null;
  } catch {
    throw Error(mutating ? 'GitHub operation indeterminate; no retry was made.' : 'GitHub operation unavailable in the selected host.');
  }
  if (!response.ok) {
    const code = body?.error?.code;
    if (response.status === 404 && !code) throw Error('GitHub operation is unavailable: no reviewed native window handoff is implemented.');
    throw Error(`GitHub operation failed (${code ?? `HTTP ${response.status}`}).${mutating ? ' No retry was made.' : ''}`);
  }
  if (!record(body) || body.ok !== true || body.home !== home || JSON.stringify(body).includes(token)) invalidReceipt();
  if (request.kind === 'pull' && (body.action !== 'pull' || body.op !== request.action || body.repo?.toLowerCase() !== request.query.repo.toLowerCase() || body.number !== request.query.number || body.head !== request.query.head)) invalidReceipt();
  if (request.kind === 'issue' && (body.action !== 'issue' || body.op !== request.action || body.repo?.toLowerCase() !== request.query.repo.toLowerCase() || body.number !== request.query.number)) invalidReceipt();
  return body;
}

/** Never treat an unsupported operation as successful. No generic window or host command can fill this gap. */
export async function runGitHubCommand(root, command, args, dependencies = {}) {
  const request = parseGitHubCommand(command, args);
  if (request.help) return GITHUB_COMMAND_HELP;
  if (command === 'open' && request.action === 'open') {
    return (dependencies.runUiDrive ?? runUiDrive)(root, { action: {
      kind: 'open-collection', integration: 'github', screen: 'github', collection: request.contribution,
      project: request.query.project ?? null, order: request.query.order ?? 'newest',
    }, json: request.json });
  }
  if (request.action !== 'list' && request.action !== 'show') {
    const result = await runGitHubOperatorAction(root, request, dependencies);
    return `${JSON.stringify(result, null, request.json ? 0 : 2)}\n`;
  }
  const result = await readGitHubCollection(root, request, dependencies);
  // JSON is also an unambiguous human-readable fallback (never emit raw terminal control sequences).
  return `${JSON.stringify(result, null, request.json ? 0 : 2)}\n`;
}
