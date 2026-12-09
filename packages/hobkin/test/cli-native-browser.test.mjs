import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { initialize, nativeBrowserEnabled, setNativeBrowser } from '../src/cli/config.mjs';
import { applyBrowserPrompt } from '../src/cli/browser-prompt.mjs';
import { backgroundDirections, buildInvocation, workDirections } from '../src/cli/harnesses.mjs';
import { durableDirections } from '../src/cli/hobkins.mjs';
import { doneExtension } from '../src/cli/done-extension.mjs';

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

test('applyBrowserPrompt switches between default Chrome guidance and native Hobkin browser across every prompt kind', () => {
  const files = [
    ['main', '../src/prompts/v2-runtime.md'],
    ['background', '../src/prompts/background.md'],
    ['durable', '../src/prompts/durable.md'],
    ['session-job', '../src/prompts/session-job.md'],
  ];

  for (const [kind, rel] of files) {
    const raw = readFileSync(new URL(rel, import.meta.url), 'utf8');
    const off = applyBrowserPrompt(raw, kind, false);
    assert.equal(off, raw, `${kind} default stays untouched when native browser is off`);
    assert.match(off, /\/chrome/, `${kind} keeps Pi /chrome fallback when off`);
    assert.doesNotMatch(off, /browser_run|hobkin browser/, `${kind} omits Hobkin browser tools when off`);

    const on = applyBrowserPrompt(raw, kind, true);
    assert.notEqual(on, raw, `${kind} switches when native browser is on`);
    assert.match(on, /browser_run/, `${kind} includes browser_run when on`);
    assert.match(on, /hobkin browser/, `${kind} includes hobkin browser CLI when on`);
    assert.doesNotMatch(on, /Hobkin does not authorize Chrome|hobkin does not authorize Chrome/, `${kind} drops the Chrome-only gate when on`);
  }
});

test('durable, background, work, and session-job prompts follow nativeBrowserEnabled(root)', t => {
  const root = tempHome(t);

  assert.match(durableDirections('abcd1234'), /\/chrome/);
  assert.doesNotMatch(durableDirections('abcd1234'), /browser_run/);
  assert.match(durableDirections('abcd1234', { nativeBrowser: true }), /browser_run/);

  assert.doesNotMatch(backgroundDirections(), /browser_run/);
  assert.match(backgroundDirections({ nativeBrowser: true }), /browser_run/);
  assert.doesNotMatch(workDirections('work-do'), /browser_run/);
  assert.match(workDirections('work-do', { nativeBrowser: true }), /browser_run/);

  const offBg = buildInvocation(sampleRequest(root), root).args.join('\n');
  assert.match(offBg, /## Chrome/);
  assert.doesNotMatch(offBg, /browser_run/);

  const offSession = buildInvocation(sampleRequest(root, { untilDone: true, extensions: [doneExtension] }), root).args.join('\n');
  assert.match(offSession, /hobkin does not authorize Chrome/);
  assert.doesNotMatch(offSession, /browser_run/);

  setNativeBrowser(root, true);

  const onBg = buildInvocation(sampleRequest(root), root).args.join('\n');
  assert.match(onBg, /## Browser/);
  assert.match(onBg, /browser_run/);

  const onSession = buildInvocation(sampleRequest(root, { untilDone: true, extensions: [doneExtension] }), root).args.join('\n');
  assert.match(onSession, /browser_run/);
  assert.doesNotMatch(onSession, /hobkin does not authorize Chrome/);
});
