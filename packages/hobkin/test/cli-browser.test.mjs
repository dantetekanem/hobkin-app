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
