import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const MCP_HELP = `  mcp list [--json]  inspect Pi's server inventory and any cached status without starting servers
  mcp show NAME [--json]  inspect one server and its last observed status
  mcp refresh [--json]  re-read Pi configuration; no new connection, sign-in or tool call
  mcp check NAME [--json]  request one explicit connection check for this exact server without logging in
  mcp enable|disable|remove NAME [--preview] [--generation SHA] [--json]  preview or apply a native-confirmed change verified by re-read
  mcp login-help NAME [--json]  inspect and get guidance for Pi's external sign-in flow, without starting it
  MCP commands accept --home directory. They concern Pi MCP servers, not desktop integrations.
  Use Pi’s own MCP manager (pi mcp add) to add configuration; this CLI never starts it.
`;
const commands = ['list', 'show', 'refresh', 'check', 'enable', 'disable', 'remove', 'login-help'];
const changes = ['enable', 'disable', 'remove'];
const helps = ['help', '--help', '-h'];
const safeName = value => typeof value === 'string' && /^(?!-)[A-Za-z0-9_-]{1,120}$/.test(value);
const usageError = () => { throw Error('Invalid MCP command. Run hobkin mcp --help.'); };

export function parseMcpCommand(args) {
  if (args.length === 1 && helps.includes(args[0]) || args.length === 2 && commands.includes(args[0]) && helps.includes(args[1])) return { help: true };
  const [command, ...words] = args;
  if (!commands.includes(command)) usageError();
  const named = !['list', 'refresh'].includes(command);
  const name = named ? words.shift() : undefined;
  if (named && !safeName(name)) usageError();
  let preview = false, json = false, generation;
  for (let i = 0; i < words.length; i++) {
    const flag = words[i];
    if (flag === '--preview' && changes.includes(command) && !preview && !generation) preview = true;
    else if (flag === '--generation' && changes.includes(command) && !preview && !generation) {
      const value = words[++i];
      if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) usageError();
      generation = value;
    } else if (flag === '--json' && !json) json = true;
    else usageError();
  }
  return { command, name, preview, json, ...(generation ? { generation } : {}) };
}

async function verifiedHome(root) {
  try {
    const home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error('Select the outer workspace.');
    const dataRoot = resolveDataRoot(home);
    if (/[\p{Cc}\p{Cf}]/u.test(home + dataRoot)) throw Error();
    return { home, dataRoot };
  } catch { throw Error('Could not resolve the selected verified Hobkin home.'); }
}

async function boundedJson(response) {
  const limit = 1024 * 1024;
  const reader = response.body?.getReader();
  if (!reader) throw Error('Invalid receipt.');
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw Error('Invalid receipt.');
      chunks.push(Buffer.from(value));
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } finally {
    await reader.cancel().catch(() => {});
  }
}

const states = ['unknown', 'disabled', 'login-required', 'disconnected', 'failed', 'connected', 'checking'];
const freshnesses = ['not-checked', 'stale', 'cached'];
const readNotice = 'Configuration read only; no connections made.';
const checkNotice = 'Fresh connection check completed; no login started.';
const loginNotice = 'Use Pi’s own MCP login flow in a terminal, then refresh here. No login was started.';
const noImpact = 'Tool and routine impact not inspected.';
const omittedNotice = 'Some configuration entries could not be identified.';
const exact = (body, names) => body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === names.length && names.every(key => Object.hasOwn(body, key));
const time = value => typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const errorCodes = ['invalid', 'forbidden', 'unauthorized', 'unavailable', 'stale', 'not-found', 'cancelled', 'busy', 'unconfirmed'];

export async function runMcpCommand(root, args) {
  const { command, name, preview, json, help, generation } = parseMcpCommand(args);
  if (help) return MCP_HELP;
  const { home, dataRoot } = await verifiedHome(root);
  let token, port;
  try {
    const client = join(home, 'client'), file = join(client, 'host.json');
    const info = await lstat(file);
    if (!(await lstat(client)).isDirectory() || !info.isFile() || info.size > 8192) throw Error();
    ({ token, port } = JSON.parse(await readFile(file, 'utf8')));
    if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token) || home.includes(token) || dataRoot.includes(token) || name?.includes(token)) throw Error();
  } catch { throw Error('Hobkin is not running in the selected home, or its host address is invalid.'); }

  const mutation = changes.includes(command) && !preview;
  const action = preview ? 'show' : command;
  const indeterminate = () => { throw Error('MCP change indeterminate. No retry was made; inspect Pi configuration before further action.'); };
  const invalid = () => { if (mutation) indeterminate(); throw Error('Invalid MCP host receipt.'); };
  let response, body;
  try {
    response = await fetch(`http://127.0.0.1:${port}/integrations/mcp`, {
      method: 'POST', redirect: 'manual', signal: AbortSignal.timeout(mutation ? 180000 : command === 'check' ? 30000 : 8000),
      headers: { authorization: `Bearer ${token}`, 'x-hobkin-home': encodeURIComponent(home), 'x-hobkin-data-root': encodeURIComponent(dataRoot), 'content-type': 'application/json' },
      body: JSON.stringify({ action, ...(name ? { name } : {}), ...(generation ? { generation } : {}) }),
    });
    if (response.status >= 300 && response.status < 400) { await response.body?.cancel(); throw Error(); }
    body = await boundedJson(response);
  } catch {
    if (mutation) indeterminate();
    throw Error('Could not reach or read the MCP inventory from the selected Hobkin host.');
  }
  if (!response.ok) {
    if (!exact(body, ['ok', 'code', 'message']) || body.ok !== false || !errorCodes.includes(body.code) || typeof body.message !== 'string' || body.message.length > 512) invalid();
    if (mutation && body.code === 'unconfirmed') indeterminate();
    const note = body.code === 'unavailable' && mutation ? ' Use Pi’s own MCP manager, then refresh here.' : body.code === 'not-found' ? ' Server is not known to the current configuration.' : '';
    throw Error(`MCP ${body.code}.${note}${mutation ? ' No retry was made.' : ''}`);
  }
  if (mutation) {
    const expectedNotice = `Pi MCP server ${command} verified by re-reading configuration.`;
    if (!exact(body, ['ok', 'home', 'servers', 'notice', 'checkedAt', 'applied', 'generation']) || body.ok !== true || body.applied !== true
      || body.home !== home || body.notice !== expectedNotice || body.checkedAt !== null
      || typeof body.generation !== 'string' || !/^[a-f0-9]{64}$/.test(body.generation)
      || !Array.isArray(body.servers) || (command === 'remove' ? body.servers.length !== 0 : body.servers.length !== 1)
      || JSON.stringify(body).includes(token)) indeterminate();
    const result = { action: command, name, applied: true, generation: body.generation, servers: body.servers, notice: body.notice };
    if (json) return `${JSON.stringify(result)}\n`;
    return `${name}: ${command} applied and verified.\n${body.notice}\n`;
  }
  const baseNotice = command === 'login-help' ? loginNotice : command === 'check' ? checkNotice : readNotice;
  if (!exact(body, ['ok', 'home', 'servers', 'notice', 'checkedAt']) || body.ok !== true || body.home !== home
    || !(body.checkedAt === null || time(body.checkedAt))
    || !Array.isArray(body.servers) || body.servers.length > 512 || JSON.stringify(body).includes(token)) invalid();
  const omittedAll = body.servers.length === 0 && body.notice === `${baseNotice} ${omittedNotice}`;
  if (body.notice !== baseNotice && !omittedAll) invalid();
  const seen = new Set();
  const servers = body.servers.map(row => {
    if (command === 'check') {
      if (!exact(row, ['name', 'state', 'freshness', 'source', 'tools', 'error', 'notices']) || !safeName(row.name) || seen.has(row.name)
        || !states.includes(row.state) || !freshnesses.includes(row.freshness) || row.source !== 'pi-global'
        || !Array.isArray(row.tools) || row.tools.length > 128
        || !row.tools.every(t => exact(t, ['name', 'effect']) && typeof t.name === 'string' && /^[A-Za-z0-9._:/-]{1,128}$/.test(t.name) && (t.effect === 'read' || t.effect === 'change'))
        || !(row.error === null || (typeof row.error === 'string' && row.error.length <= 256))
        || !Array.isArray(row.notices) || ![1, 2].includes(row.notices.length) || row.notices[0] !== checkNotice || (row.notices.length === 2 && row.notices[1] !== omittedNotice)) invalid();
      seen.add(row.name);
      return { name: row.name, state: row.state, freshness: row.freshness, source: 'pi-global', tools: row.tools, error: row.error, notices: row.notices };
    }
    if (!exact(row, ['name', 'state', 'freshness', 'source', 'tools', 'notices']) || !safeName(row.name) || seen.has(row.name)
      || !states.includes(row.state) || !freshnesses.includes(row.freshness) || row.source !== 'pi-global' || row.tools !== null
      || !Array.isArray(row.notices) || ![1, 2].includes(row.notices.length) || row.notices[0] !== noImpact || (row.notices.length === 2 && row.notices[1] !== omittedNotice)) invalid();
    const observed = !['unknown', 'disabled'].includes(row.state);
    if (observed && (row.freshness === 'not-checked' || body.checkedAt === null)
      || !observed && row.freshness === 'cached' || row.state === 'disabled' && row.freshness !== 'not-checked') invalid();
    seen.add(row.name);
    return { name: row.name, state: row.state, freshness: row.freshness, source: 'pi-global', tools: null, notices: row.notices.length === 2 ? [noImpact, omittedNotice] : [noImpact] };
  });
  if (name && (servers.length !== 1 || servers[0].name !== name)) invalid();
  const omitted = omittedAll || servers.some(row => row.notices.length === 2);
  const notice = `${baseNotice}${command === 'login-help' ? ' See pi mcp login in Pi’s own terminal.' : ''}${omitted ? ` ${omittedNotice}` : ''}`;
  const result = { servers, checkedAt: body.checkedAt, notice, ...(preview ? { preview: true, requested: command, applied: false, impact: null } : {}) };
  if (json) return `${JSON.stringify(result)}\n`;
  const rows = servers.map(row => `${row.name}: ${row.state} (${row.freshness}); source: Pi global config.${command === 'check' && Array.isArray(row.tools) ? ` Tools: ${row.tools.length}.` : ''}\n`).join('');
  return `${rows || 'No configured MCP servers observed.\n'}Last check: ${body.checkedAt ?? 'not checked'}\n${command === 'check' ? '' : `${noImpact}\n`}${notice}\n${preview ? `Preview only: ${command}; no change applied. Exact concurrent changes are currently unavailable here.\n` : ''}`;
}
