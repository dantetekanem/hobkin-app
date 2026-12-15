import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { copyFileSync, cpSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { initialize, loadConfig, nativeBrowserEnabled, setNativeBrowser } from '../src/cli/config.mjs';
import { applyBrowserPrompt, browserSection } from '../src/cli/browser-prompt.mjs';
import { backgroundDirections, buildInvocation, workDirections } from '../src/cli/harnesses.mjs';
import { durableDirections } from '../src/cli/hobkins.mjs';
import { doneExtension } from '../src/cli/done-extension.mjs';
import { openPiSession } from '../src/cli/pi-session.mjs';
import { buildDirectionsOf } from '../src/cli/work/build-directions.mjs';

function assertDefaultBrowserOpenException(text, label) {
  assert.match(text, /`http:\/\/` or `https:\/\/` page in their default browser/, `${label} scopes the exception to HTTP(S) pages in the default browser`);
  assert.match(text, /OS URL opener \(such as `open` on macOS\) without requiring (?:`\/chrome` or )?browser automation permission/, `${label} allows opening via the OS URL opener without automation permission`);
  assert.match(text, /[Oo]pening a page alone grants no permission to inspect, read, sign in to, or interact with it/, `${label} limits opening alone to no inspection, sign-in, or interaction`);
  assert.match(text, /never bypasses (?:automation blocks, )?private-access, sign-in, (?:or )?consent(?:, or anti-automation)? rules/, `${label} preserves private-access, sign-in, consent, and anti-bypass rules`);
  assert.doesNotMatch(text, /do not launch a browser,\s*grant access/, `${label} removes the blanket prohibition on launching a browser`);
  assert.doesNotMatch(text, /switch (?:to an external )?browsers?\./, `${label} removes unqualified prohibition on switching browsers`);
}

function assertGuardrails(text, mode, label) {
  if (mode === 'default') {
    assert.match(text, /Hobkin does not authorize Chrome|hobkin does not authorize Chrome/, `${label} keeps Chrome non-authorization`);
    assert.match(text, /\/chrome/, `${label} keeps Pi /chrome consent flow`);
    assert.match(text, /do not launch a browser for automation, grant access, retry, or switch browsers to bypass it/, `${label} keeps automation anti-bypass rule`);
  } else {
    assert.match(text, /browser_run/, `${label} includes browser_run when native browser is on`);
    assert.match(text, /hobkin browser/, `${label} includes hobkin browser CLI when native browser is on`);
    assert.match(text, /for automation/, `${label} scopes external-browser restriction to automation`);
    assert.match(text, /human verification/, `${label} keeps human verification stop rule`);
    assert.match(text, /do not retry through another tool|Do not switch tools to continue/, `${label} keeps anti-bypass rule`);
  }
}

async function renderMainPromptsOffline(t, nativeBrowser, openSession = openPiSession) {
  const refuse = () => { throw Error('Real SDK, provider, network, or process/browser execution forbidden'); };
  const mocks = [
    t.mock.method(globalThis, 'fetch', refuse),
    ...['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork'].map(name => t.mock.method(childProcess, name, refuse)),
  ];
  syncBuiltinESMExports();
  try {
    const root = tempHome(t);
    if (nativeBrowser) setNativeBrowser(root, true);
    const config = loadConfig(root);
    config.main = { cwd: root, effort: 'medium' };

    let loaderOptions;
    let sessionOptions;
    const session = { model: null, thinkingLevel: 'medium', dispose() {}, bindExtensions: async () => {}, getActiveToolNames: () => sessionOptions.tools };
    await openSession({ root, config }, {
      agentDir: join(root, 'agent'),
      loadSdk: async () => ({
        SessionManager: { open: () => ({ getSessionId: () => 'fake' }) },
        SettingsManager: { create: () => ({ applyOverrides() {} }), inMemory: value => ({ isolated: value }) },
        DefaultResourceLoader: class {
          constructor(options) { loaderOptions = options; }
          async reload() {}
          getExtensions() { return { extensions: loaderOptions.additionalExtensionPaths.map(path => ({ path })), errors: [] }; }
          getSkills() { return { skills: [], diagnostics: [] }; }
          getPrompts() { return { prompts: [], diagnostics: [] }; }
        },
        ModelRuntime: { create: refuse },
        createAgentSession: refuse,
        createCodemodeExtension: () => () => {},
        createToolSearchExtension: () => () => {},
        createMcpExtension: refuse,
      }),
      createSession: async options => { sessionOptions = options; return { session }; },
    });
    return loaderOptions.appendSystemPrompt.join('\n\n');
  } finally {
    for (const mocked of mocks.reverse()) mocked.mock.restore();
    syncBuiltinESMExports();
  }
}

function tempHome(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-native-browser-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  initialize(root, { cwd: root, now: '2026-01-01T00:00:00Z' });
  return root;
}

function sampleRequest(root, extra = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    harness: 'pi',
    model: null,
    effort: 'medium',
    cwd: root,
    prompt: 'Check the site.',
    sessionFile: join(root, 'jobs', 'one.jsonl'),
    ...extra,
  };
}

test('nativeBrowserEnabled defaults to false on fresh homes and persists toggles in config.json', t => {
  const root = tempHome(t);
  assert.equal(nativeBrowserEnabled(root), false);

  assert.deepEqual(setNativeBrowser(root, true), { enabled: true });
  assert.equal(nativeBrowserEnabled(root), true);
  assert.equal(JSON.parse(readFileSync(join(root, 'config.json'), 'utf8')).nativeBrowser.enabled, true);

  assert.deepEqual(setNativeBrowser(root, false), { enabled: false });
  assert.equal(nativeBrowserEnabled(root), false);
  assert.throws(() => setNativeBrowser(root, 'yes'), /on or off/);
});

const promptUrl = name => new URL(`../src/prompts/${name}.md`, import.meta.url);
const browserTemplates = {
  main: 'v2-runtime',
  background: 'background',
  durable: 'durable',
  'session-job': 'session-job',
};

test('applyBrowserPrompt switches between default Chrome guidance and native Hobkin browser across every prompt kind', () => {
  for (const [kind, template] of Object.entries(browserTemplates)) {
    const raw = readFileSync(promptUrl(template), 'utf8');
    const off = applyBrowserPrompt(raw, kind, false);
    assert.equal(off, raw, `${kind} default stays untouched when native browser is off`);
    assert.ok(off.includes(browserSection(kind, 'default')), `${kind} file matches browser-directions.md default section`);
    assert.match(off, /\/chrome/, `${kind} keeps Pi /chrome fallback when off`);
    assert.doesNotMatch(off, /browser_run|hobkin browser/, `${kind} omits Hobkin browser tools when off`);
    assertDefaultBrowserOpenException(off, `${kind}:default`);
    assertGuardrails(off, 'default', `${kind}:default`);

    const on = applyBrowserPrompt(raw, kind, true);
    assert.notEqual(on, raw, `${kind} switches when native browser is on`);
    assert.ok(on.includes(browserSection(kind, 'native')), `${kind} native output contains browser-directions.md native section`);
    assert.match(on, /browser_run/, `${kind} includes browser_run when on`);
    assert.match(on, /hobkin browser/, `${kind} includes hobkin browser CLI when on`);
    assert.doesNotMatch(on, /Hobkin does not authorize Chrome|hobkin does not authorize Chrome/, `${kind} drops the Chrome-only gate when on`);
    assertDefaultBrowserOpenException(on, `${kind}:native`);
    assertGuardrails(on, 'native', `${kind}:native`);
  }
});

// Load real runtime code once from an isolated copy so we can edit prompts while it stays loaded.
function livePromptFixture(t) {
  const runtime = mkdtempSync(join(tmpdir(), 'hobkin-browser-runtime-'));
  t.after(() => rmSync(runtime, { recursive: true, force: true }));
  cpSync(fileURLToPath(new URL('../src/', import.meta.url)), join(runtime, 'src'), { recursive: true });
  copyFileSync(new URL('../package.json', import.meta.url), join(runtime, 'package.json'));
  symlinkSync(fileURLToPath(new URL('../node_modules/', import.meta.url)), join(runtime, 'node_modules'), 'dir');
  const path = name => join(runtime, 'src', 'prompts', `${name}.md`);
  return {
    read: name => readFileSync(path(name), 'utf8'),
    write: (name, text) => writeFileSync(path(name), text),
    load: module => import(join(runtime, 'src', 'cli', `${module}.mjs`)),
  };
}

async function liveBrowserRoute(t, kind, load) {
  if (kind === 'main') {
    const { openPiSession } = await load('pi-session');
    return () => renderMainPromptsOffline(t, true, openPiSession);
  }
  if (kind === 'durable') {
    const { durableDirections } = await load('hobkins');
    return () => durableDirections('abcd1234', { nativeBrowser: true });
  }
  const root = tempHome(t);
  setNativeBrowser(root, true);
  const { buildInvocation } = await load('harnesses');
  const { doneExtension } = await load('done-extension');
  const options = kind === 'session-job' ? { untilDone: true, extensions: [doneExtension] } : {};
  return () => {
    const { args } = buildInvocation(sampleRequest(root, options), root);
    return args[args.indexOf('--append-system-prompt') + 1];
  };
}

for (const [kind, template] of Object.entries(browserTemplates)) {
  test(`${kind} loads edited browser guidance without restarting and rejects template drift`, async t => {
    const { read, write, load } = livePromptFixture(t);
    const render = await liveBrowserRoute(t, kind, load);
    const { browserSection } = await load('browser-prompt');
    const directions = read('browser-directions');
    const raw = read(template);
    const fallback = browserSection(kind, 'default');
    const native = browserSection(kind, 'native');
    assert.ok((await render()).includes(native));

    const newFallback = fallback.replace('Exception:', 'Updated default guidance. Exception:');
    const newNative = native.replace('Exception:', 'Updated native guidance. Exception:');
    write('browser-directions', directions.replace(fallback, newFallback).replace(native, newNative));
    write(template, raw.replace(fallback, newFallback));

    const refreshed = await render();
    assert.ok(refreshed.includes(newNative), 'next assembly uses the updated native section');
    assert.ok(!refreshed.includes(newFallback), 'the updated default section was replaced');
    assertGuardrails(refreshed, 'native', kind);
    assertDefaultBrowserOpenException(refreshed, kind);

    write(template, raw);
    await assert.rejects(async () => render(), new RegExp(`Prompt for ${kind} does not contain its default browser section`));
  });
}

test('browser section lookups reject missing sections after a live edit', async t => {
  const { write, load } = livePromptFixture(t);
  const { applyBrowserPrompt, browserSection } = await load('browser-prompt');
  const { buildDirectionsOf } = await load('work/build-directions');
  const fallback = browserSection('background', 'default');
  assertGuardrails(buildDirectionsOf(['order', 'item'], { nativeBrowser: true }), 'native', 'pulse before edit');

  write('browser-directions', `<!-- background:default -->\n${fallback}\n`);
  assert.throws(() => applyBrowserPrompt(fallback, 'background', true), /Missing browser prompt section: background:native/);
  assert.throws(() => buildDirectionsOf(['order', 'item'], { nativeBrowser: true }), /Missing browser prompt section: background:native/);
  assert.equal(applyBrowserPrompt(fallback, 'background', false), fallback);
});

test('standalone main runtime prompts render the default-browser opening exception and guardrails offline', async t => {
  const offMain = await renderMainPromptsOffline(t, false);
  assertDefaultBrowserOpenException(offMain, 'rendered main:default');
  assertGuardrails(offMain, 'default', 'rendered main:default');
  assert.match(offMain, /Opening banking, financial, health or government accounts/, 'main:default keeps private-access approval rule');
  assert.match(offMain, /A signed-in session is not permission/, 'main:default keeps signed-in session boundary');

  const onMain = await renderMainPromptsOffline(t, true);
  assertDefaultBrowserOpenException(onMain, 'rendered main:native');
  assertGuardrails(onMain, 'native', 'rendered main:native');
  assert.match(onMain, /Opening banking, financial, health or government accounts/, 'main:native keeps private-access approval rule');
  assert.match(onMain, /A signed-in session is not permission/, 'main:native keeps signed-in session boundary');
});

test('durable, background, work, pulse build, and session-job prompts follow nativeBrowserEnabled(root) with the default-browser exception', t => {
  const root = tempHome(t);

  const offDurable = durableDirections('abcd1234');
  const onDurable = durableDirections('abcd1234', { nativeBrowser: true });
  assert.match(offDurable, /\/chrome/);
  assert.doesNotMatch(offDurable, /browser_run/);
  assert.match(onDurable, /browser_run/);
  assertDefaultBrowserOpenException(offDurable, 'durable:default');
  assertGuardrails(offDurable, 'default', 'durable:default');
  assertDefaultBrowserOpenException(onDurable, 'durable:native');
  assertGuardrails(onDurable, 'native', 'durable:native');

  const offBackground = backgroundDirections();
  const onBackground = backgroundDirections({ nativeBrowser: true });
  const offWork = workDirections('work-do');
  const onWork = workDirections('work-do', { nativeBrowser: true });
  const offPulse = buildDirectionsOf(['order', 'item']);
  const onPulse = buildDirectionsOf(['order', 'item'], { nativeBrowser: true });

  assert.doesNotMatch(offBackground, /browser_run/);
  assert.match(onBackground, /browser_run/);
  assert.doesNotMatch(offWork, /browser_run/);
  assert.match(onWork, /browser_run/);
  for (const [label, text] of [['background:default', offBackground], ['work:default', offWork], ['pulse:default', offPulse]]) {
    assertDefaultBrowserOpenException(text, label);
    assertGuardrails(text, 'default', label);
    assert.match(text, /A signed-in session is not permission/, `${label} keeps signed-in session boundary`);
  }
  for (const [label, text] of [['background:native', onBackground], ['work:native', onWork], ['pulse:native', onPulse]]) {
    assertDefaultBrowserOpenException(text, label);
    assertGuardrails(text, 'native', label);
    assert.match(text, /A signed-in session is not permission/, `${label} keeps signed-in session boundary`);
  }

  const offBg = buildInvocation(sampleRequest(root), root).args.join('\n');
  assert.match(offBg, /## Chrome/);
  assert.doesNotMatch(offBg, /browser_run/);
  assertDefaultBrowserOpenException(offBg, 'invocation background:default');
  assertGuardrails(offBg, 'default', 'invocation background:default');

  const offSession = buildInvocation(sampleRequest(root, { untilDone: true, extensions: [doneExtension] }), root).args.join('\n');
  assert.match(offSession, /hobkin does not authorize Chrome/);
  assert.doesNotMatch(offSession, /browser_run/);
  assertDefaultBrowserOpenException(offSession, 'invocation session-job:default');
  assertGuardrails(offSession, 'default', 'invocation session-job:default');

  setNativeBrowser(root, true);

  const onBg = buildInvocation(sampleRequest(root), root).args.join('\n');
  assert.match(onBg, /## Browser/);
  assert.match(onBg, /browser_run/);
  assertDefaultBrowserOpenException(onBg, 'invocation background:native');
  assertGuardrails(onBg, 'native', 'invocation background:native');

  const onSession = buildInvocation(sampleRequest(root, { untilDone: true, extensions: [doneExtension] }), root).args.join('\n');
  assert.match(onSession, /browser_run/);
  assert.doesNotMatch(onSession, /hobkin does not authorize Chrome/);
  assertDefaultBrowserOpenException(onSession, 'invocation session-job:native');
  assertGuardrails(onSession, 'native', 'invocation session-job:native');
});
