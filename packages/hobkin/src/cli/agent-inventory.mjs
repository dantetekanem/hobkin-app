import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const AGENT_INVENTORY_HELP = '  agents list [--kind main|durable|job] [--state working|waiting|running|idle|unknown] [--json] [--home directory]  list the live agents (read-only)\n  agents show KIND:ID [--json] [--home directory]  inspect one live agent\n';
const kinds = ['main', 'durable', 'job'];
const states = { main: ['working', 'waiting', 'unknown'], durable: ['working', 'waiting', 'unknown'], job: ['running', 'waiting', 'idle'] };
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export async function runAgentInventory(root, args) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0]) || ['list', 'show'].includes(args[0]) && args.length === 2 && ['--help', '-h'].includes(args[1])) return AGENT_INVENTORY_HELP;
  const [command, ...flags] = args;
  const invalidArgs = () => { throw Error('Invalid agents command. Run hobkin agents --help.'); };
  if (command !== 'list' && command !== 'show') invalidArgs();
  const handle = command === 'show' ? flags.shift() : undefined;
  if (command === 'show' && !(handle === 'main:main' || /^(durable|job):[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(handle ?? ''))) invalidArgs();
  let kind, state, json = false;
  while (flags.length) {
    const flag = flags.shift();
    if (flag === '--json' && !json) json = true;
    else if (command === 'list' && flag === '--kind' && kind === undefined) {
      kind = flags.shift();
      if (!kinds.includes(kind)) invalidArgs();
    } else if (command === 'list' && flag === '--state' && state === undefined) {
      state = flags.shift();
      if (!Object.values(states).flat().includes(state)) invalidArgs();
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
  const validEffort = value => ['unknown', 'default', 'off', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'].includes(value);
  const rows = body.agents.map(item => {
    if (!kinds.includes(item?.kind) || !text(item.id) || !item.id.startsWith(`${item.kind}:`) || !idPattern.test(item.id.slice(item.kind.length + 1)) || !text(item.name) || item.name.length > 256 || !states[item.kind].includes(item.state)) invalid();
    if (item.kind === 'main' && item.id !== 'main:main') invalid();
    const owner = item.owner ?? 'unknown', project = item.project ?? 'unknown', model = item.model ?? 'unknown', effort = item.effort ?? 'unknown';
    if (![owner, project, model, effort].every(text) || !['user','unknown'].includes(owner) || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(project) || project.includes('..') || model.length > 128 || model.includes('..') || !(/^[A-Za-z0-9._-]+\/[A-Za-z0-9._:-]+$/.test(model) || /^(?:gemini-[A-Za-z0-9._-]+|unknown|default|opus|sonnet|haiku|fable)$/.test(model)) || !validEffort(effort)) invalid();
    if (item.requestedEffort !== undefined && (!text(item.requestedEffort) || !validEffort(item.requestedEffort))) invalid();
    if (item.effectiveEffort !== undefined && item.effectiveEffort !== null && (!text(item.effectiveEffort) || !validEffort(item.effectiveEffort))) invalid();
    return {
      kind: item.kind, id: item.id, name: item.name, state: item.state, owner, project, model, effort,
      ...(item.requestedEffort !== undefined ? { requestedEffort: item.requestedEffort } : {}),
      ...(item.effectiveEffort !== undefined ? { effectiveEffort: item.effectiveEffort } : {}),
    };
  });
  if (rows.filter(row => row.kind === 'main').length !== 1 || new Set(rows.map(row => row.id)).size !== rows.length) invalid();
  const line = row => {
    const evidence = [
      ...(row.requestedEffort !== undefined ? [`requestedEffort=${row.requestedEffort}`] : []),
      ...(row.effectiveEffort !== undefined ? [`effectiveEffort=${row.effectiveEffort ?? 'unconfirmed'}`] : []),
    ];
    return `${row.id}  ${row.name}  ${row.state}  owner=${row.owner} project=${row.project} model=${row.model} effort=${row.effort}${evidence.length ? ` ${evidence.join(' ')}` : ''}\n`;
  };
  if (handle) {
    const row = rows.find(row => row.id === handle);
    if (!row) throw Error('Agent not listed in the live inventory.');
    return json ? `${JSON.stringify(row)}\n` : line(row);
  }
  const listed = rows.filter(row => (!kind || row.kind === kind) && (!state || row.state === state));
  if (json) return `${JSON.stringify(listed)}\n`;
  if (!listed.length) return `No ${state ? `${state} ` : ''}${kind ? `${kind} ` : ''}agents.\n`;
  return listed.map(line).join('');
}
