import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { parseMcpCommand, runMcpCommand } from '../src/cli/mcp-command.mjs';

const entry = fileURLToPath(new URL('../src/cli/main.mjs', import.meta.url));

test('MCP grammar does not accept unmatched flags, credentials or extra selectors', () => {
  assert.deepEqual(parseMcpCommand(['remove', 'notes', '--preview', '--json']), { command: 'remove', name: 'notes', preview: true, json: true });
  for (const words of [[], ['list', 'notes'], ['show'], ['show', '--json'], ['show', 'https://server/?key=credential'], ['show', 'notes', '--args'], ['list', '--json', '--json'], ['refresh', '--preview'], ['remove', 'notes', '--yes'], ['remove', 'notes', '--preview', '--preview']]) assert.throws(() => parseMcpCommand(words), /Invalid MCP command/);
  assert.deepEqual(parseMcpCommand(['--help']), { help: true });
});

const token = 'fixture-private-host-token';
const server = (name = 'notes') => ({ name, state: 'login-required', freshness: 'cached', source: 'pi-global', tools: null, notices: ['Tool and routine impact not inspected.'] });
const readNotice = 'Configuration read only; no connections made.';
const signInNotice = 'Use Pi’s own MCP login flow in a terminal, then refresh here. No login was started.';

test('CLI reads and previews with no effect; refuses unsafe receipts and never retries a mutation', async t => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-mcp-command-')));
  mkdirSync(join(root, 'client'));
  const requests = [];
  let mode = 'normal';
  const endpoint = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks));
    requests.push({ path: req.url, method: req.method, headers: req.headers, body });
    if (mode === 'drop') { res.destroy(); return; }
    if (body.action === 'remove') {
      res.writeHead(409).end(JSON.stringify({ ok: false, code: 'cancelled', message: `not approved ${token}` })); return;
    }
    if (body.action === 'enable') { res.writeHead(503).end(JSON.stringify({ ok: false, code: 'unavailable', message: 'cannot change' })); return; }
    const receipt = { ok: true, home: root, servers: [server()], notice: body.action === 'login-help' ? signInNotice : readNotice, checkedAt: '2025-01-02T03:04:05.000Z' };
    if (mode === 'injection') receipt.servers[0].name = token;
    if (mode === 'wrong-home') receipt.home = '/wrong';
    if (mode === 'unknown') receipt.servers = [{ ...server(), state: 'unknown', freshness: 'not-checked' }];
    if (mode === 'stale') receipt.servers = [{ ...server(), state: 'unknown', freshness: 'stale' }];
    if (mode === 'bad-tools') receipt.servers[0].tools = [{ payload: token }];
    if (mode === 'omitted') receipt.servers[0].notices.push('Some configuration entries could not be identified.');
    if (mode === 'all-omitted') {
      receipt.servers = [];
      receipt.notice += ' Some configuration entries could not be identified.';
    }
    res.end(JSON.stringify(receipt));
  });
  await new Promise(resolve => endpoint.listen(0, '127.0.0.1', resolve));
  t.after(() => { endpoint.close(); rmSync(root, { recursive: true, force: true }); });
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: endpoint.address().port, token }));
  assert.match(await runMcpCommand(root, ['list']), /login-required.*cached/);
  assert.deepEqual(JSON.parse(await runMcpCommand(root, ['show', 'notes', '--json'])).servers, [server()]);
  assert.match(await runMcpCommand(root, ['refresh']), /no connections made/i);
  assert.match(await runMcpCommand(root, ['login-help', 'notes']), /No login was started/);
  assert.match(await runMcpCommand(root, ['remove', 'notes', '--preview']), /preview.*no change/i);
  assert.deepEqual(requests.map(r => r.body.action), ['list', 'show', 'refresh', 'login-help', 'show']);
  for (const request of requests) {
    assert.equal(request.path, '/integrations/mcp');
    assert.equal(request.method, 'POST');
    assert.equal(request.headers.authorization, `Bearer ${token}`);
    assert.equal(request.headers['x-hobkin-home'], encodeURIComponent(root));
    assert.equal(request.headers['x-hobkin-data-root'], encodeURIComponent(root));
  }
  await assert.rejects(runMcpCommand(root, ['remove', 'notes']), /cancelled/);
  await assert.rejects(runMcpCommand(root, ['enable', 'notes']), /unavailable/);
  mode = 'drop';
  await assert.rejects(runMcpCommand(root, ['disable', 'notes']), /indeterminate/i);
  assert.equal(requests.filter(r => r.body.action === 'disable').length, 1);
  for (const unsafe of ['injection', 'wrong-home', 'bad-tools']) {
    mode = unsafe;
    await assert.rejects(runMcpCommand(root, ['list']), /invalid.*receipt/i);
  }
  for (const omitted of ['omitted', 'all-omitted']) {
    mode = omitted;
    assert.match(await runMcpCommand(root, ['list']), /Some configuration entries could not be identified/);
  }
  mode = 'unknown';
  assert.match(await runMcpCommand(root, ['list']), /unknown.*not-checked/);
  mode = 'stale';
  assert.match(await runMcpCommand(root, ['list']), /unknown.*stale/);
  mode = 'normal';
  // Exercise the actual entrypoint and both aliases with a disposable home, not just the module.
  const cli = (...words) => promisify(execFile)(process.execPath, [entry, ...words, '--home', root], {
    cwd: root, env: { ...process.env, HOME: root, HOBKIN_HOME: root, HOBKIN_TURN: '' }, timeout: 5000,
  });
  const actual = await cli('mcp', 'list', '--json');
  assert.deepEqual(JSON.parse(actual.stdout).servers, [server()]);
  const alias = await cli('integrations', 'mcp', 'remove', 'notes', '--preview');
  assert.match(alias.stdout, /preview.*no change/i);
  await assert.rejects(cli('mcp', 'remove', 'notes'), error => error.code === 1 && /cancelled/.test(error.stderr) && !error.stderr.includes(token));
  const beforeInvalid = requests.length;
  await assert.rejects(cli('mcp', 'list', '--json', '--json'));
  assert.equal(requests.length, beforeInvalid);
  rmSync(join(root, 'client', 'host.json'));
  await assert.rejects(runMcpCommand(root, ['list']), /not running/i);
});
