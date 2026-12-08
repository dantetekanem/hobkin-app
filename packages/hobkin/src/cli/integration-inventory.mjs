import { readFile, realpath } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { resolveDataRoot } from './migration/admission.mjs';

export const INTEGRATION_INVENTORY_HELP = '  integrations list [--active] [--json] [--home directory]  list the live desktop integration catalog (read-only)\n';
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const controls = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u;

export async function runIntegrationInventory(root, args) {
  if (args.length === 1 && ['help', '--help', '-h'].includes(args[0]) || args[0] === 'list' && args.length === 2 && ['--help', '-h'].includes(args[1])) return INTEGRATION_INVENTORY_HELP;
  const [command, ...flags] = args;
  if (command !== 'list' || flags.some(flag => !['--active', '--json'].includes(flag)) || new Set(flags).size !== flags.length) throw Error('Invalid integrations command. Run hobkin integrations --help.');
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
    response = await fetch(`http://127.0.0.1:${port}/integrations/list`, {
      method: 'GET', redirect: 'manual', signal: AbortSignal.timeout(8000),
      headers: { authorization: `Bearer ${token}`, 'X-Hobkin-Home': encodeURIComponent(home) },
    });
  } catch { throw Error('Could not reach the running Hobkin host.'); }
  if (!response.ok) throw Error(`Integration inventory unavailable (HTTP ${response.status}).`);
  let body;
  try { body = await response.json(); } catch { throw Error('Invalid integration inventory receipt.'); }
  const invalid = () => { throw Error('Invalid integration inventory receipt.'); };
  const text = value => typeof value === 'string' && !!value.length && !controls.test(value) && !value.includes(token);
  const id = value => text(value) && idPattern.test(value);
  if (body?.ok !== true || body.home !== home || !text(body.home) || !Array.isArray(body.integrations)) invalid();
  const rows = body.integrations.map(item => {
    if (!id(item?.id) || !text(item.name) || item.name.length > 256 || typeof item.running !== 'boolean' || !Array.isArray(item.screens) || !item.screens.every(id) || (!item.running && item.screens.length)) invalid();
    return { id: item.id, name: item.name, running: item.running, screens: item.screens };
  });
  if (new Set(rows.map(row => row.id)).size !== rows.length) invalid();
  const listed = flags.includes('--active') ? rows.filter(row => row.running) : rows;
  if (flags.includes('--json')) return `${JSON.stringify(listed)}\n`;
  if (!listed.length) return flags.includes('--active') ? 'No active integrations.\n' : 'No integrations.\n';
  return listed.map(row => `${row.id}  ${row.name}  ${row.running ? 'running' : 'paused'}${row.screens.length ? `  [${row.screens.join(', ')}]` : ''}\n`).join('');
}
