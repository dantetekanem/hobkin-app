import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Readable } from 'node:stream';
import test from 'node:test';
import { parseBrowserArgs, parseStepTokens, runBrowserCommand, tokenizeCommand, USAGE } from '../src/cli/browser.mjs';

const temp = () => mkdtempSync(join(tmpdir(), 'hobkin-cli-browser-'));

test('tokenizeCommand handles quotes, escapes, and throws on unclosed quotes', () => {
  assert.deepEqual(tokenizeCommand("open 'https://example.com/a b' --flag"), ['open', 'https://example.com/a b', '--flag']);
  assert.deepEqual(tokenizeCommand('fill "User Email" "alice@example.org"'), ['fill', 'User Email', 'alice@example.org']);
  assert.deepEqual(tokenizeCommand('type "hello \\"world\\""'), ['type', 'hello "world"']);
  assert.throws(() => tokenizeCommand('click "unclosed'), /Unclosed quote/);
});

test('parseStepTokens converts subcommands and flags into browser_run steps', () => {
  assert.deepEqual(parseStepTokens(['open', 'https://example.org']), { do: 'open', url: 'https://example.org' });
  assert.deepEqual(parseStepTokens(['read', '--all', '--within', 'main']), { do: 'read', what: 'all', within: 'main' });
  assert.deepEqual(parseStepTokens(['read', '--text']), { do: 'read', what: 'text' });
  assert.deepEqual(parseStepTokens(['click', '--xy', '120,45', '--right', '--mod', 'shift,meta']), {
    do: 'click',
    x: 120,
    y: 45,
    button: 'right',
    modifiers: ['shift', 'meta'],
  });
  assert.deepEqual(parseStepTokens(['press', 'ArrowLeft+Space', '--hold', '250', '--repeat', '4', '--delay', '20']), {
    do: 'press',
    key: 'ArrowLeft+Space',
    holdMs: 250,
    repeat: 4,
    delayMs: 20,
  });
  assert.deepEqual(parseStepTokens(['drag', '--from', '10,20', '--to', '200,150']), {
    do: 'drag',
    x: 10,
    y: 20,
    toX: 200,
    toY: 150,
  });
  assert.deepEqual(parseStepTokens(['scroll', '--by', '300', '--dx', '-20', '--xy', '50,50']), {
    do: 'scroll',
    by: 300,
    dx: -20,
    x: 50,
    y: 50,
  });
  assert.deepEqual(parseStepTokens(['wait', '1500']), { do: 'wait', ms: 1500 });
  assert.deepEqual(parseStepTokens(['wait', '--text', 'Welcome']), { do: 'wait', text: 'Welcome' });
  assert.deepEqual(parseStepTokens(['screenshot', '--annotate']), { do: 'screenshot', annotate: true });
  assert.deepEqual(parseStepTokens(['signin', '--item', 'Admin', '--submit']), { do: 'signin', item: 'Admin', submit: true });
  assert.deepEqual(parseStepTokens(['open', '/tmp/report.pdf']), { do: 'open', file: '/tmp/report.pdf' });
  assert.deepEqual(parseStepTokens(['open', '~/Downloads/chart.html']), { do: 'open', file: '~/Downloads/chart.html' });
  assert.deepEqual(parseStepTokens(['upload', 'e7']), { do: 'upload', on: 'e7' });
  assert.deepEqual(parseStepTokens(['upload', 'e7', '/tmp/a.pdf', '/tmp/b.png']), {
    do: 'upload',
    on: 'e7',
    files: ['/tmp/a.pdf', '/tmp/b.png'],
  });
  assert.deepEqual(parseStepTokens(['upload', '/tmp/single.pdf']), { do: 'upload', files: ['/tmp/single.pdf'] });
  assert.deepEqual(parseStepTokens(['upload', '--dir', 'e7', '~/folder']), {
    do: 'upload',
    on: 'e7',
    files: ['~/folder'],
    directory: true,
  });
  assert.deepEqual(parseStepTokens(['drop', 'e5', '/tmp/photo.png']), {
    do: 'drop',
    on: 'e5',
    files: ['/tmp/photo.png'],
  });
  assert.deepEqual(parseStepTokens(['drop', '--xy', '120,240', '/tmp/a.png', '/tmp/b.png']), {
    do: 'drop',
    x: 120,
    y: 240,
    files: ['/tmp/a.png', '/tmp/b.png'],
  });
  assert.deepEqual(parseStepTokens(['paste', 'hello world', '--on', 'e2']), {
    do: 'paste',
    on: 'e2',
    text: 'hello world',
  });
  assert.deepEqual(parseStepTokens(['paste', '--file', '/tmp/a.png', '--file', '/tmp/b.png']), {
    do: 'paste',
    files: ['/tmp/a.png', '/tmp/b.png'],
  });
  assert.deepEqual(parseStepTokens(['check', 'e3']), { do: 'check', on: 'e3' });
  assert.deepEqual(parseStepTokens(['uncheck', 'e3']), { do: 'uncheck', on: 'e3' });
  assert.deepEqual(parseStepTokens(['select', 'e4', '--options', 'Red,Blue']), {
    do: 'select',
    on: 'e4',
    options: ['Red', 'Blue'],
  });
  assert.deepEqual(parseStepTokens(['drag', 'e1', 'e2', '--position', 'bottom', '--steps', '20', '--mode', 'html5']), {
    do: 'drag',
    on: 'e1',
    to: 'e2',
    position: 'bottom',
    dragSteps: 20,
    mode: 'html5',
  });
  assert.deepEqual(parseStepTokens(['drag', 'e3', '--dx', '120', '--dy', '-10', '--mode', 'native']), {
    do: 'drag',
    on: 'e3',
    dx: 120,
    dy: -10,
    mode: 'native',
  });
  assert.deepEqual(parseStepTokens(['dialog']), { do: 'dialog', action: 'status' });
  assert.deepEqual(parseStepTokens(['dialog', 'accept', 'Leo']), { do: 'dialog', action: 'accept', text: 'Leo' });
  assert.deepEqual(parseStepTokens(['dialog', 'dismiss']), { do: 'dialog', action: 'dismiss' });
  assert.deepEqual(parseStepTokens(['downloads', '--wait', '--timeout', '5000']), {
    do: 'downloads',
    wait: true,
    timeoutMs: 5000,
  });
  assert.deepEqual(parseStepTokens(['screenshot', '--full']), { do: 'screenshot', full: true });
  assert.deepEqual(parseStepTokens(['screenshot', '--on', 'e1']), { do: 'screenshot', on: 'e1' });
  assert.deepEqual(parseStepTokens(['pdf', '--out', '/tmp/out.pdf']), { do: 'pdf', path: '/tmp/out.pdf' });
  assert.deepEqual(parseStepTokens(['zoom', 'in']), { do: 'zoom', action: 'in' });
  assert.deepEqual(parseStepTokens(['zoom', '1.5']), { do: 'zoom', level: 1.5 });
  assert.deepEqual(parseStepTokens(['find', 'needle', '--prev', '--case']), {
    do: 'find',
    text: 'needle',
    direction: 'prev',
    caseSensitive: true,
  });
  assert.deepEqual(parseStepTokens(['find', '--clear']), { do: 'find', clear: true });
  assert.deepEqual(parseStepTokens(['pages', 'focus', 'p1']), { do: 'pages', action: 'focus', id: 'p1' });
  assert.deepEqual(parseStepTokens(['pages', 'close', 'p1']), { do: 'pages', action: 'close', id: 'p1' });
  assert.throws(() => parseStepTokens(['fly']), /Unknown browser command/);
  assert.throws(() => parseStepTokens(['click', '--xy', '-5,10']), /non-negative/);
});

test('parseBrowserArgs handles help, batch, raw JSON run, and global options', async () => {
  assert.deepEqual(await parseBrowserArgs([]), { help: true });
  assert.deepEqual(await parseBrowserArgs(['help']), { help: true });

  const batched = await parseBrowserArgs([
    '--hobkin', '874beeff', '--json',
    'batch',
    'open https://example.org',
    'press Space --repeat 4',
    'read --all',
  ]);
  assert.equal(batched.help, false);
  assert.equal(batched.hobkin, '874beeff');
  assert.deepEqual(batched.input, {
    target: 'canvas',
    json: true,
    steps: [
      { do: 'open', url: 'https://example.org' },
      { do: 'press', key: 'Space', repeat: 4 },
      { do: 'read', what: 'all' },
    ],
  });

  const fromStdin = await parseBrowserArgs(['run', '-'], Readable.from(['[{"do":"read","what":"text"}]']));
  assert.equal(fromStdin.help, false);
  assert.deepEqual(fromStdin.input, { target: 'canvas', steps: [{ do: 'read', what: 'text' }] });
});

test('an admitted routine sends only its private dispatch credential, never the title or a personal Canvas selector', async t => {
  const root = temp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'client'));
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: 49999, token: 'fixture' }));
  const env = { HOBKIN_ROUTINE_BROWSER: 'dispatch', HOBKIN_RUN: 'A public title', HOBKIN_TURN: 'unrelated' };
  const bodies = [];
  const fetchImpl = async (_url, request) => {
    bodies.push(JSON.parse(request.body));
    return Response.json({ ok: true, text: 'Result' });
  };
  for (const args of [['read'], ['handoff']]) await runBrowserCommand(root, args, { env, fetchImpl });
  for (const args of [['--main', 'read'], ['--hobkin', 'abcdef12', 'read'], ['--main', 'toolbar', 'address']]) {
    await assert.rejects(runBrowserCommand(root, args, { env, fetchImpl }), /routine.*own browser/i);
  }
  assert.deepEqual(bodies, ['read', 'handoff'].map(verb => ({ input: { target: 'canvas', do: verb }, routineToken: 'dispatch' })));
});

test('only isolated lookups have room for all three attempts on a single CLI request', async t => {
  const root = temp();
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'client'));
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: 49999, token: 'fixture' }));
  const deadlines = [];
  const fetchImpl = async (_url, request) => {
    deadlines.push(request.timeout);
    return Response.json({ ok: true, text: 'Result' });
  };
  const env = { HOBKIN_ROUTINE_BROWSER: 'dispatch' };
  const open = 'open https://example.org';
  for (const args of [['read'], ['batch', open], ['batch', open, 'read'], ['batch', open, 'click e1'], ['handoff']]) {
    await runBrowserCommand(root, args, { env, fetchImpl });
  }
  await runBrowserCommand(root, ['batch', open, 'read'], { env: {}, fetchImpl });
  assert.deepEqual(deadlines, [600_000, 600_000, 600_000, undefined, undefined, undefined]);
});

test('runBrowserCommand posts authenticated requests to the running host and routes turn tokens', async () => {
  const root = temp();
  const helpResult = await runBrowserCommand(root, ['help']);
  assert.equal(helpResult.text, USAGE);

  await assert.rejects(runBrowserCommand(root, ['read']), /Hobkin is not running/);

  mkdirSync(join(root, 'client'), { recursive: true });
  writeFileSync(join(root, 'client', 'host.json'), JSON.stringify({ port: 49999, token: 'secret-host-token' }));

  const seen = [];
  const fakeFetch = async (url, init) => {
    seen.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ ok: true, text: 'https://example.org/\ne1 button "Go" @(40,20)' }),
    };
  };

  const out = await runBrowserCommand(root, ['batch', 'open https://example.org', 'read'], {
    env: { HOBKIN_TURN: 'turn-abc', HOBKIN_RUN: 'hobkin:874beeff:3' },
    fetchImpl: fakeFetch,
  });
  assert.match(out.text, /e1 button "Go"/);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, 'http://127.0.0.1:49999/browser/run');
  assert.equal(seen[0].headers.authorization, 'Bearer secret-host-token');
  assert.equal(seen[0].body.turnToken, 'turn-abc');
  assert.equal(seen[0].body.runId, 'hobkin:874beeff:3');
  assert.deepEqual(seen[0].body.input, {
    target: 'canvas',
    steps: [{ do: 'open', url: 'https://example.org' }, { do: 'read' }],
  });

  const failingFetch = async () => ({
    ok: true,
    status: 200,
    text: async () => JSON.stringify({ ok: false, text: 'No 1Password login matched example.org.' }),
  });
  await assert.rejects(runBrowserCommand(root, ['--main', 'signin'], { fetchImpl: failingFetch }), /No 1Password login/);
});
