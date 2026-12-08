import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const AGENT_INVENTORY_HELP = '  agents list [--kind main|durable|job] [--json] [--home directory]  list the live agents (read-only)\n';
const kinds = ['main', 'durable', 'job'];
const states = { main: ['working', 'waiting', 'unknown'], durable: ['working', 'waiting', 'unknown'], job: ['running', 'waiting', 'idle'] };
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export async function runAgentInventory(root, args) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0]) || args[0] === 'list' && args.length === 2 && ['--help', '-h'].includes(args[1])) return AGENT_INVENTORY_HELP;
  const [command, ...flags] = args;
  const invalidArgs = () => { throw Error('Invalid agents command. Run hobkin agents --help.'); };
  if (command !== 'list') invalidArgs();
  let kind, json = false;
  while (flags.length) {
    const flag = flags.shift();
    if (flag === '--json' && !json) json = true;
    else if (flag === '--kind' && kind === undefined) {
      kind = flags.shift();
      if (!kinds.includes(kind)) invalidArgs();
    } else invalidArgs();
  }
  let home;
  try {
    home = await realpath(root);
    if (basename(home) === 'data' && basename(dirname(dirname(home))) === 'migration') throw Error('Select the outer workspace.');
    resolveDataRoot(home);
  } catch { throw Error('Could not resolve the selected verified Hobkin home.'); }
  let address;
  try { address = JSON.parse(await readFile(join(home, 'client', 'host.json'), 'utf8')); }
  catch { throw Error('Hobkin is not running in the selected home, or its host address is invalid.'); }
  const { port, token } = address ?? {};
  if (!Number.isInteger(port) || port < 1 || port > 65535 || typeof token !== 'string' || !/^[A-Za-z0-9._~+/-]+=*$/.test(token)) throw Error('Invalid Hobkin host address.');
  let response;
  try {
    response = await fetch(`http://127.0.0.1:${port}/agents/list`, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home) },
    });
  } catch { throw Error('Could not reach the running Hobkin host.'); }
  if (!response.ok) throw Error(`Agent inventory unavailable (HTTP ${response.status}).`);
  let body;
  try { body = await response.json(); } catch { throw Error('Invalid agent inventory receipt.'); }
  const invalid = () => { throw Error('Invalid agent inventory receipt.'); };
  const text = value => typeof value === 'string' && !!value.trim() && !controls.test(value) && !value.includes(token);
  if (body?.ok !== true || body.home !== home || !text(body.home) || !Array.isArray(body.agents)) invalid();
  const rows = body.agents.map(item => {
    if (!kinds.includes(item?.kind) || !text(item.id) || !item.id.startsWith(`${item.kind}:`) || !idPattern.test(item.id.slice(item.kind.length + 1)) || !text(item.name) || item.name.length > 256 || !states[item.kind].includes(item.state)) invalid();
    if (item.kind === 'main' && item.id !== 'main:main') invalid();
    return { kind: item.kind, id: item.id, name: item.name, state: item.state };
  });
  if (rows.filter(row => row.kind === 'main').length !== 1 || new Set(rows.map(row => row.id)).size !== rows.length) invalid();
  const listed = kind ? rows.filter(row => row.kind === kind) : rows;
  if (json) return `${JSON.stringify(listed)}\n`;
  if (!listed.length) return `No ${kind ? `${kind} ` : ''}agents.\n`;
  return listed.map(row => `${row.id}  ${row.name}  ${row.state}\n`).join('');
}
