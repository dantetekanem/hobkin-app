import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { catalogAt } from '../src/cli/work/verification/catalog.mjs';
import { runProperty } from '../src/cli/work/verification/engine.mjs';
import { checkIsolation, createSandboxWorkspace, HEGEL_SANDBOX_PROFILE, runInSandbox } from '../src/cli/work/verification/sandbox.mjs';
import { ownSandbox } from './helpers/own-sandbox.mjs';

function git(cwd, args) {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: {
      PATH: process.env.PATH ?? '/usr/bin:/bin',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_NOSYSTEM: '1',
    },
  }).trim();
}

function makeRepo(t, files = {}) {
  const dir = mkdtempSync(join(tmpdir(), 'hobkin-prop-fixture-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  git(dir, ['init', '-q', '-b', 'main']);
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '--allow-empty', '-m', 'initial']);
  const head = git(dir, ['rev-parse', 'HEAD']);
  return { dir, head };
}

function commitFiles(dir, files, message = 'update') {
  for (const [rel, content] of Object.entries(files)) {
    const abs = join(dir, rel);
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, content, 'utf8');
  }
  git(dir, ['add', '-A']);
  git(dir, ['commit', '-q', '-m', message]);
  return git(dir, ['rev-parse', 'HEAD']);
}

function hegelRule(overrides = {}) {
  return {
    id: 'prop-safety',
    rule: 'State stays consistent under synthetic faults',
    files: ['src/model.mjs'],
    engine: 'hegel',
    adapter: 'test/prop.mjs',
    cases: 16,
    steps: 6,
    ...overrides,
  };
}

function bombadilRule(overrides = {}) {
  return {
    id: 'ui-invariant',
    rule: 'Counter never goes negative',
    files: ['web/app.html'],
    engine: 'bombadil',
    adapter: 'test/ui.spec.ts',
    fixture: 'web/app.html',
    traceFile: 'test/scenario.bin',
    digest: 'b'.repeat(64),
    ...overrides,
  };
}

function makeTmpBase(t) {
  const base = mkdtempSync('/private/tmp/hobkin-prop-testbase-');
  t.after(() => rmSync(base, { recursive: true, force: true }));
  return base;
}

test('input, rule, and replay validation fail closed without returning violated', async t => {
  const { dir, head } = makeRepo(t, {
    'src/model.mjs': 'export const ok = true;\n',
    'test/prop.mjs': 'export default () => true;\n',
    'web/app.html': '<!doctype html><html><body>ok</body></html>\n',
    'test/ui.spec.ts': 'export const prop = true;\n',
  });

  const invalidCases = [
    { name: 'missing repo', req: { repo: '', head, rule: hegelRule() } },
    { name: 'short head', req: { repo: dir, head: head.slice(0, 12), rule: hegelRule() } },
    { name: 'ref name head', req: { repo: dir, head: 'HEAD', rule: hegelRule() } },
    { name: 'unknown engine', req: { repo: dir, head, rule: hegelRule({ engine: 'shell' }) } },
    { name: 'cases below 1', req: { repo: dir, head, rule: hegelRule({ cases: 0 }) } },
    { name: 'cases above 100', req: { repo: dir, head, rule: hegelRule({ cases: 101 }) } },
    { name: 'non-integer steps', req: { repo: dir, head, rule: hegelRule({ steps: 2.5 }) } },
    { name: 'steps above 30', req: { repo: dir, head, rule: hegelRule({ steps: 31 }) } },
    { name: 'path traversal adapter', req: { repo: dir, head, rule: hegelRule({ adapter: '../escape.mjs' }) } },
    { name: 'URL adapter', req: { repo: dir, head, rule: hegelRule({ adapter: 'https://evil.example/a.mjs' }) } },
    { name: 'hegel with fixture', req: { repo: dir, head, rule: hegelRule({ fixture: 'web/app.html' }) } },
    { name: 'bombadil missing fixture', req: { repo: dir, head, rule: bombadilRule({ fixture: undefined }) } },
    { name: 'bombadil URL fixture', req: { repo: dir, head, rule: bombadilRule({ fixture: 'https://example.com/index.html' }) } },
    { name: 'bombadil js adapter', req: { repo: dir, head, rule: bombadilRule({ adapter: 'test/prop.mjs' }) } },
    { name: 'invalid action id', req: { repo: dir, head, rule: hegelRule({ actions: ['ok', 'rm -rf /'] }) } },
    { name: 'duplicate actions', req: { repo: dir, head, rule: hegelRule({ actions: ['restart', 'restart'] }) } },
    { name: 'smuggled browserConsent in rule', req: { repo: dir, head, rule: bombadilRule({ browserConsent: true }) } },
    { name: 'smuggled command in rule', req: { repo: dir, head, rule: hegelRule({ command: 'echo hi' }) } },
    { name: 'bad digest format', req: { repo: dir, head, rule: hegelRule({ digest: 'not-hex' }) } },
    { name: 'replay non-array', req: { repo: dir, head, rule: hegelRule(), replay: 'restart' } },
    { name: 'replay unsafe token', req: { repo: dir, head, rule: hegelRule(), replay: ['secret=token123'] } },
    { name: 'replay exceeds max steps', req: { repo: dir, head, rule: hegelRule(), replay: Array(31).fill('restart') } },
  ];

  for (const { name, req } of invalidCases) {
    const res = await runProperty(req);
    assert.equal(res.state, 'unavailable', `${name}: expected unavailable, got ${JSON.stringify(res)}`);
    assert.equal(res.trace, undefined, `${name}: unavailable must not include trace`);
    assert.equal(typeof res.reason, 'string', `${name}: expected reason string`);
    assert.ok(res.reason.length > 0, `${name}: reason should be non-empty`);
  }
});

test('refuses to launch anything when macOS sandbox-exec isolation is unavailable', async t => {
  const { dir, head } = makeRepo(t, {
    'src/model.mjs': 'export const ok = true;\n',
    'test/prop.mjs': 'export default () => false;\n',
  });

  const nonDarwin = await runProperty(
    { repo: dir, head, rule: hegelRule() },
    { sandbox: { platform: 'linux' } },
  );
  assert.equal(nonDarwin.state, 'unavailable');
  assert.match(nonDarwin.reason, /sandbox-exec|isolat/i);

  const missingSandboxExec = await runProperty(
    { repo: dir, head, rule: hegelRule() },
    { sandbox: { platform: 'darwin', sandboxExecPath: '/nonexistent/sandbox-exec' } },
  );
  assert.equal(missingSandboxExec.state, 'unavailable');
  assert.match(missingSandboxExec.reason, /sandbox-exec|isolat/i);
});

test('Hegel runs committed JS and TS adapters in isolation, passes valid properties, and uses default actions', ownSandbox, async t => {
  const tmpBase = makeTmpBase(t);
  const { dir, head } = makeRepo(t, {
    'src/state.ts': `
export function applyActions(actions: string[]): number {
  let balance = 0;
  for (const action of actions) {
    if (action === 'restart') balance = Math.max(0, balance);
    if (action === 'timeout') balance += 0;
    if (action === 'write-interrupted') balance = Math.max(0, balance);
    if (action === 'reorder') balance += 1;
  }
  return balance;
}
`,
    'test/prop.mjs': `
const ALLOWED = new Set(['restart', 'timeout', 'write-interrupted', 'reorder']);
export default (actions) => Array.isArray(actions) && actions.every(a => ALLOWED.has(a));
`,
    'test/prop.ts': `
import { applyActions } from '../src/state.ts';
export default async function check(actions: string[]): Promise<boolean> {
  return applyActions(actions) >= 0;
}
`,
  });

  const jsRes = await runProperty(
    { repo: dir, head, rule: hegelRule({ adapter: 'test/prop.mjs', files: ['src/state.ts'], cases: 16, steps: 6 }) },
    { sandbox: { tmpBase } },
  );
  assert.equal(jsRes.state, 'passed');
  assert.equal(jsRes.trace, undefined);
  assert.ok(Number.isSafeInteger(jsRes.cases) && jsRes.cases >= 1);

  const tsRes = await runProperty(
    { repo: dir, head, rule: hegelRule({ adapter: 'test/prop.ts', files: ['src/state.ts'], cases: 12, steps: 6 }) },
    { sandbox: { tmpBase } },
  );
  assert.equal(tsRes.state, 'passed');
  assert.ok(Number.isSafeInteger(tsRes.cases) && tsRes.cases >= 1);

  // Empty actions array falls back to default actions rather than failing.
  const emptyActionsRes = await runProperty(
    { repo: dir, head, rule: hegelRule({ adapter: 'test/prop.mjs', files: ['src/state.ts'], actions: [], cases: 8 }) },
    { sandbox: { tmpBase } },
  );
  assert.equal(emptyActionsRes.state, 'passed');

  assert.deepEqual(readdirSync(tmpBase), [], 'no temporary sandbox directories left behind');
});

test('Hegel finds, shrinks, and replay-confirms a counterexample, then passes replay after fix', ownSandbox, async t => {
  const { dir, head: buggyHead } = makeRepo(t, {
    'src/queue.mjs': `
export function runSequence(actions) {
  let sawTimeout = false;
  for (const action of actions) {
    if (action === 'timeout') sawTimeout = true;
    else if (action === 'reorder' && sawTimeout) return false;
  }
  return true;
}
`,
    'test/prop.mjs': `
import { runSequence } from '../src/queue.mjs';
export default async function check(actions) {
  // Intentionally mutate incoming array to verify engine snapshots inputs safely.
  const copy = [...actions];
  actions.push('tampered-mutation');
  console.log('noisy adapter log line');
  return runSequence(copy);
}
`,
  });

  const rule = hegelRule({
    files: ['src/queue.mjs'],
    adapter: 'test/prop.mjs',
    cases: 40,
    steps: 6,
  });

  const found = await runProperty({ repo: dir, head: buggyHead, rule });
  assert.equal(found.state, 'violated');
  assert.deepEqual(found.trace, ['timeout', 'reorder'], 'Hegel must shrink counterexample to minimal failing sequence');
  assert.ok(Number.isSafeInteger(found.cases) && found.cases >= 1);

  // Replay saved counterexample against buggy head reproduces the violation.
  const replayedBug = await runProperty({ repo: dir, head: buggyHead, rule, replay: found.trace });
  assert.equal(replayedBug.state, 'violated');
  assert.deepEqual(replayedBug.trace, ['timeout', 'reorder']);
  assert.equal(replayedBug.cases, 1);

  // Commit fix: replay saved counterexample against fixed head passes.
  const fixedHead = commitFiles(dir, {
    'src/queue.mjs': `
export function runSequence() {
  return true;
}
`,
  }, 'fix queue reorder after timeout');

  const replayedFix = await runProperty({ repo: dir, head: fixedHead, rule, replay: found.trace });
  assert.equal(replayedFix.state, 'passed');
  assert.equal(replayedFix.trace, undefined);
  assert.equal(replayedFix.cases, 1);

  // Discovery on fixed head passes.
  const fixedDiscovery = await runProperty({ repo: dir, head: fixedHead, rule });
  assert.equal(fixedDiscovery.state, 'passed');
});

test('Hegel supports empty-sequence counterexample [] and replay []', ownSandbox, async t => {
  const { dir, head } = makeRepo(t, {
    'src/broken.mjs': 'export const broken = true;\n',
    'test/prop.mjs': 'export default () => false;\n',
  });

  const rule = hegelRule({ files: ['src/broken.mjs'], cases: 16, steps: 6 });
  const res = await runProperty({ repo: dir, head, rule });
  assert.equal(res.state, 'violated');
  assert.deepEqual(res.trace, []);

  const replayRes = await runProperty({ repo: dir, head, rule, replay: [] });
  assert.equal(replayRes.state, 'violated');
  assert.deepEqual(replayRes.trace, []);
});

test('adapter throws, non-booleans, syntax errors, and abrupt exit never become violations', async t => {
  const adapters = [
    { name: 'sync throw', code: 'export default () => { throw new Error("boom"); };\n' },
    { name: 'async throw non-Error', code: 'export default async () => { throw "oops"; };\n' },
    { name: 'returns undefined', code: 'export default () => undefined;\n' },
    { name: 'returns zero', code: 'export default () => 0;\n' },
    { name: 'returns string false', code: 'export default () => "false";\n' },
    { name: 'syntax error', code: 'export default () => {{{;\n' },
    { name: 'missing default export', code: 'export const check = () => false;\n' },
    { name: 'abrupt process.exit(0)', code: 'export default () => { process.exit(0); };\n' },
  ];

  for (const { name, code } of adapters) {
    const { dir, head } = makeRepo(t, {
      'src/a.mjs': 'export const a = 1;\n',
      'test/prop.mjs': code,
    });
    const res = await runProperty({ repo: dir, head, rule: hegelRule({ files: ['src/a.mjs'], cases: 8 }) });
    assert.equal(res.state, 'unavailable', `${name}: expected unavailable, got ${JSON.stringify(res)}`);
    assert.equal(res.trace, undefined, `${name}: must not include trace`);
    assert.ok(typeof res.reason === 'string' && res.reason.length > 0, `${name}: expected reason`);
  }
});

test('non-reproducible cross-case stateful leak fails replay confirmation and never returns violated', async t => {
  const { dir, head } = makeRepo(t, {
    'src/flaky.mjs': 'export const x = 1;\n',
    'test/prop.mjs': `
let seen = 0;
export default function check() {
  seen += 1;
  // Passes first 3 calls in a process, then fails forever within the same process.
  // A fresh isolated replay starts with seen=0 and returns true, proving this is not a reproducible trace.
  return seen <= 3;
}
`,
  });

  const res = await runProperty({ repo: dir, head, rule: hegelRule({ files: ['src/flaky.mjs'], cases: 12, steps: 4 }) });
  assert.equal(res.state, 'unavailable', `expected unavailable for non-reproducible leak, got ${JSON.stringify(res)}`);
  assert.equal(res.trace, undefined);
});

test('real sandbox-exec enforces network, home, repo-path, spawn, and env isolation and uses committed head only', ownSandbox, async t => {
  const secretSentinel = 'TOP_SECRET_CREDENTIAL_XYZ_987';
  const prevSecret = process.env.HOBKIN_TEST_SECRET_SENTINEL;
  process.env.HOBKIN_TEST_SECRET_SENTINEL = secretSentinel;
  t.after(() => {
    if (prevSecret === undefined) delete process.env.HOBKIN_TEST_SECRET_SENTINEL;
    else process.env.HOBKIN_TEST_SECRET_SENTINEL = prevSecret;
  });

  const outsideDir = mkdtempSync(join(tmpdir(), 'hobkin-outside-secret-'));
  const outsideFile = join(outsideDir, 'credentials.txt');
  writeFileSync(outsideFile, 'do-not-read-me', 'utf8');
  t.after(() => rmSync(outsideDir, { recursive: true, force: true }));

  const realHome = homedir();
  const { dir } = makeRepo(t, {
    'src/value.mjs': 'export const committed = "v1";\n',
    'src/not-an-input.txt': 'not for the property',
  });
  const cleanHead = commitFiles(dir, {
    'test/prop.mjs': `
import { readFileSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { committed } from '../src/value.mjs';

export default async function check() {
  if (committed !== 'v1') return false;
  if (process.env.HOBKIN_TEST_SECRET_SENTINEL) return false;
  if (process.env.HOME === ${JSON.stringify(realHome)}) return false;
  if (process.cwd() === ${JSON.stringify(dir)}) return false;

  // Reading host files outside sandbox must fail.
  let outsideBlocked = false;
  try { readFileSync(${JSON.stringify(outsideFile)}, 'utf8'); } catch { outsideBlocked = true; }
  if (!outsideBlocked) return false;

  // Reading original repo path must fail.
  let origRepoBlocked = false;
  try { readFileSync(${JSON.stringify(join(dir, 'src/value.mjs'))}, 'utf8'); } catch { origRepoBlocked = true; }
  if (!origRepoBlocked) return false;

  let undeclaredBlocked = false;
  try { readFileSync('src/not-an-input.txt', 'utf8'); } catch { undeclaredBlocked = true; }
  if (!undeclaredBlocked) return false;

  // Spawning external binaries must fail.
  let spawnBlocked = false;
  try { execFileSync('/bin/echo', ['nope']); } catch { spawnBlocked = true; }
  if (!spawnBlocked) return false;

  // Outgoing network must fail.
  let netBlocked = false;
  try { await fetch('https://example.com'); } catch { netBlocked = true; }
  if (!netBlocked) return false;

  return true;
}
`,
  }, 'add sandbox isolation adapter');

  // Dirty uncommitted working-tree edits and untracked files MUST be ignored and untouched.
  writeFileSync(join(dir, 'src/value.mjs'), 'export const committed = "DIRTY_UNCOMMITTED";\n', 'utf8');
  writeFileSync(join(dir, 'untracked-secret.env'), 'TOKEN=123\n', 'utf8');

  const res = await runProperty({
    repo: dir,
    head: cleanHead,
    rule: hegelRule({ files: ['src/value.mjs'], cases: 4, steps: 2 }),
  });

  assert.equal(res.state, 'passed', `expected sandbox isolation assertions to pass, got ${JSON.stringify(res)}`);
  assert.equal(readFileSync(join(dir, 'src/value.mjs'), 'utf8'), 'export const committed = "DIRTY_UNCOMMITTED";\n');
  assert.equal(existsSync(join(dir, 'untracked-secret.env')), true);
});

test('committed symlink adapter is rejected fail-closed', async t => {
  const { dir } = makeRepo(t, {
    'src/target.mjs': 'export default () => false;\n',
  });
  mkdirSync(join(dir, 'test'), { recursive: true });
  symlinkSync('../src/target.mjs', join(dir, 'test/link-prop.mjs'));
  git(dir, ['add', 'test/link-prop.mjs']);
  git(dir, ['commit', '-q', '-m', 'add symlink adapter']);
  const head = git(dir, ['rev-parse', 'HEAD']);

  const res = await runProperty({
    repo: dir,
    head,
    rule: hegelRule({ files: ['src/target.mjs'], adapter: 'test/link-prop.mjs' }),
  });
  assert.equal(res.state, 'unavailable');
  assert.equal(res.trace, undefined);
});

test('AbortSignal interrupts a running property check cleanly without a check deadline', ownSandbox, async t => {
  const tmpBase = makeTmpBase(t);
  const { dir, head } = makeRepo(t, {
    'src/slow.mjs': 'export const slow = true;\n',
    'test/prop.mjs': `
export default async function check() {
  await new Promise(() => {});
  return true;
}
`,
  });

  // Pre-aborted signal returns interrupted immediately.
  const preAborted = new AbortController();
  preAborted.abort();
  const preRes = await runProperty(
    { repo: dir, head, rule: hegelRule({ files: ['src/slow.mjs'] }) },
    { signal: preAborted.signal, sandbox: { tmpBase } },
  );
  assert.equal(preRes.state, 'interrupted');

  // Mid-flight abort terminates the sandboxed worker and cleans up temp workspace.
  const controller = new AbortController();
  const pending = runProperty(
    { repo: dir, head, rule: hegelRule({ files: ['src/slow.mjs'], cases: 4, steps: 2 }) },
    { signal: controller.signal, sandbox: { tmpBase } },
  );
  setTimeout(() => controller.abort(), 150);
  const res = await pending;
  assert.equal(res.state, 'interrupted');
  assert.equal(res.trace, undefined);

  assert.deepEqual(readdirSync(tmpBase), [], 'interrupted run must still clean up temp workspace');
});

test('Bombadil fails closed without explicit browser consent and when binary is absent', async t => {
  const { dir, head } = makeRepo(t, {
    'web/app.html': '<!doctype html><html><body><button id="dec">-</button></body></html>\n',
    'test/ui.spec.ts': 'export const ok = true;\n',
  });
  const rule = bombadilRule();

  // No consent -> unavailable.
  const noConsent = await runProperty({ repo: dir, head, rule });
  assert.equal(noConsent.state, 'unavailable');
  assert.match(noConsent.reason, /consent/i);

  // Consent scoped to wrong ruleId -> unavailable.
  const wrongScope = await runProperty({ repo: dir, head, rule }, { browserConsent: { granted: true, ruleId: 'other-rule' } });
  assert.equal(wrongScope.state, 'unavailable');
  assert.match(wrongScope.reason, /consent/i);

  // Never rely on the test computer actually lacking an installed browser or Bombadil.
  const missingBin = await runProperty({ repo: dir, head, rule }, {
    browserConsent: { granted: true, ruleId: rule.id, digest: rule.digest },
    bombadil: { binaries: [] },
  });
  assert.equal(missingBin.state, 'unavailable');
  assert.match(missingBin.reason, /bombadil/i);
});

test('Bombadil replays the approved finite trace, confirms in a clean workspace, and can replay the saved finding', async t => {
  const { dir, head } = makeRepo(t, {
    'web/app.html': '<!doctype html><h1>Committed V1</h1>',
    'test/ui.spec.ts': 'export const nonNegative = true;',
    'test/scenario.bin': 'synthetic-browser-actions',
  });
  writeFileSync(join(dir, 'web/app.html'), 'DIRTY');
  const rule = bombadilRule();
  const browserConsent = { granted: true, ruleId: rule.id, digest: rule.digest };
  const request = { repo: dir, head, rule };
  const calls = [];
  const run = (codes, replay, consent = browserConsent) => runProperty({ ...request, replay }, {
    browserConsent: consent,
    bombadil: {
      executor: async ({ args, cwd }) => {
        calls.push({ args, cwd });
        assert.equal(args.indexOf('--reproduce') > 0, true);
        assert.equal(args.includes('--time-limit'), false);
        assert.equal(args.includes('--exit-on-violation'), false);
        assert.equal(args.includes('--no-sandbox'), false);
        assert.equal(args.includes('--headless'), true);
        assert.equal(readFileSync(args[args.indexOf('--reproduce') + 1], 'utf8'), 'synthetic-browser-actions');
        const fixture = args.find(arg => arg.startsWith('file://'));
        assert.match(readFileSync(fileURLToPath(fixture), 'utf8'), /Committed V1/);
        return { code: codes.shift(), exitSignal: null, interrupted: false, stderr: 'private browser contents' };
      },
    },
  });
  assert.equal((await run([0], undefined, { ...browserConsent, digest: 'a'.repeat(64) })).state, 'unavailable');
  assert.equal(calls.length, 0);
  assert.deepEqual(await run([0]), { state: 'passed', cases: 1 });
  const found = await run([2, 2]);
  assert.equal(found.state, 'violated');
  assert.equal(calls.length, 3);
  assert.notEqual(calls[1].cwd, calls[2].cwd);
  assert.deepEqual(found.trace, ['trace-' + rule.digest]);
  assert.deepEqual(await run([2], found.trace), found);
  assert.equal(calls.length, 4);
  assert.equal((await run([0], ['old-trace'])).state, 'unavailable');
  assert.equal(calls.length, 4);
  assert.equal((await run([2, 0])).state, 'unavailable');
  const broken = await run([1]);
  assert.equal(broken.state, 'unavailable');
  assert.equal(JSON.stringify(broken).includes('private browser contents'), false);
});

test('injected backend hook works for tests and still enforces violation counterexample invariants', async t => {
  const { dir, head } = makeRepo(t, {
    'src/model.mjs': 'export const ok = true;\n',
    'test/prop.mjs': 'export default () => true;\n',
  });
  const rule = hegelRule();

  const okRes = await runProperty(
    { repo: dir, head, rule },
    { backend: async () => ({ state: 'passed', cases: 16 }) },
  );
  assert.deepEqual(okRes, { state: 'passed', cases: 16 });

  const badViolNoTrace = await runProperty(
    { repo: dir, head, rule },
    { backend: async () => ({ state: 'violated' }) },
  );
  assert.equal(badViolNoTrace.state, 'unavailable');

  const badViolSecretTrace = await runProperty(
    { repo: dir, head, rule },
    { backend: async () => ({ state: 'violated', trace: ['token=secret value'] }) },
  );
  assert.equal(badViolSecretTrace.state, 'unavailable');

  const thrownBackend = await runProperty(
    { repo: dir, head, rule },
    { backend: async () => { throw new Error('infra exploded'); } },
  );
  assert.equal(thrownBackend.state, 'unavailable');
  assert.equal(thrownBackend.trace, undefined);
});

test('non-existent commit OID, blob OID, and .gitattributes export-ignore are handled safely', ownSandbox, async t => {
  const { dir, head } = makeRepo(t, {
    '.gitattributes': 'test/prop.mjs export-ignore\n',
    'src/m.mjs': 'export const ok = true;\n',
    'test/prop.mjs': 'export default () => true;\n',
  });

  // Unknown 40-hex OID -> unavailable.
  const unknown = await runProperty({ repo: dir, head: '0'.repeat(40), rule: hegelRule({ files: ['src/m.mjs'] }) });
  assert.equal(unknown.state, 'unavailable');

  // Valid Git blob OID (not a commit) -> unavailable.
  const blobOid = git(dir, ['rev-parse', `${head}:test/prop.mjs`]);
  const notCommit = await runProperty({ repo: dir, head: blobOid, rule: hegelRule({ files: ['src/m.mjs'] }) });
  assert.equal(notCommit.state, 'unavailable');

  // .gitattributes export-ignore must NOT hide committed adapter bytes.
  const ignoredAttr = await runProperty({ repo: dir, head, rule: hegelRule({ files: ['src/m.mjs'], cases: 4 }) });
  assert.equal(ignoredAttr.state, 'passed');
});

test('cross-case TMPDIR state pollution fails replay confirmation and error reasons redact secrets and host paths', async t => {
  const { dir: leakDir, head: leakHead } = makeRepo(t, {
    'src/disk.mjs': 'export const ok = true;\n',
    'test/prop.mjs': `
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
export default function check() {
  const marker = join(process.env.TMPDIR, 'polluted.flag');
  if (existsSync(marker)) return false;
  writeFileSync(marker, '1');
  return true;
}
`,
  });

  const leakRes = await runProperty({
    repo: leakDir,
    head: leakHead,
    rule: hegelRule({ files: ['src/disk.mjs'], cases: 8, steps: 3 }),
  });
  assert.equal(leakRes.state, 'unavailable');
  assert.equal(leakRes.trace, undefined);

  const { dir: secretDir, head: secretHead } = makeRepo(t, {
    'src/s.mjs': 'export const ok = true;\n',
    'test/prop.mjs': `
export default function check() {
  throw new Error('Failed at /Users/alice/.ssh/id_rsa with Bearer super-secret-jwt and token=abc123 calling https://api.private.test/v1');
}
`,
  });

  const secretRes = await runProperty({
    repo: secretDir,
    head: secretHead,
    rule: hegelRule({ files: ['src/s.mjs'], cases: 4 }),
  });
  assert.equal(secretRes.state, 'unavailable');
  assert.equal(secretRes.reason.includes('/Users/alice'), false);
  assert.equal(secretRes.reason.includes('super-secret-jwt'), false);
  assert.equal(secretRes.reason.includes('abc123'), false);
  assert.equal(secretRes.reason.includes('api.private.test'), false);
});

test('CommonJS .cjs adapter and custom bounded actions shrink and integrate with catalogAt', ownSandbox, async t => {
  const { dir, head } = makeRepo(t, {
    'src/ledger.mjs': 'export const ledger = true;\n',
    'test/ledger-prop.cjs': `
module.exports = function check(actions) {
  let crashed = false;
  for (const act of actions) {
    if (act === 'crash') crashed = true;
    if (act === 'recover' && crashed) return false;
  }
  return true;
};
`,
    'web/panel.html': '<!doctype html><html><body>ok</body></html>\n',
    'test/panel.spec.ts': 'export const ok = true;\n',
    'test/panel.bin': 'synthetic trace',
    '_specs/properties.json': JSON.stringify([
      {
        id: 'ledger-crash-recover',
        rule: 'Recovery after crash preserves ledger invariant',
        files: ['src/ledger.mjs'],
        engine: 'hegel',
        adapter: 'test/ledger-prop.cjs',
        actions: ['enqueue', 'crash', 'recover'],
        cases: 40,
        steps: 6,
      },
      {
        id: 'panel-ui-check',
        rule: 'Panel stays visible',
        files: ['web/panel.html'],
        engine: 'bombadil',
        adapter: 'test/panel.spec.ts',
        fixture: 'web/panel.html',
        traceFile: 'test/panel.bin',
      },
    ], null, 2),
  });

  const catalog = await catalogAt(dir, head);
  const hegelBinding = catalog.find(entry => entry.id === 'ledger-crash-recover');
  const bombadilBinding = catalog.find(entry => entry.id === 'panel-ui-check');
  assert.ok(hegelBinding);
  assert.ok(bombadilBinding);

  const hegelRes = await runProperty({ repo: dir, head, rule: hegelBinding });
  assert.equal(hegelRes.state, 'violated');
  assert.deepEqual(hegelRes.trace, ['crash', 'recover']);

  const bombadilRes = await runProperty({ repo: dir, head, rule: bombadilBinding });
  assert.equal(bombadilRes.state, 'unavailable');
  assert.match(bombadilRes.reason, /consent/i);
});

test('required subjects must exist in the pinned commit, even if a check never imports them', async t => {
  const { dir, head } = makeRepo(t, { 'test/prop.mjs': 'export default () => true;' });
  const result = await runProperty({ repo: dir, head, rule: hegelRule() });
  assert.equal(result.state, 'unavailable');
});

test('runInSandbox enforces bounded timeoutMs and reaps detached sandbox process groups on parent exit', ownSandbox, async t => {
  const isolation = checkIsolation();
  assert.equal(isolation.ok, true);
  const tmpBase = makeTmpBase(t);
  const workspace = await createSandboxWorkspace(tmpBase);
  t.after(() => workspace.cleanup());

  const bunBin = realpathSync(process.execPath);

  // 1. Bounded timeoutMs kills a hanging sandboxed child and reports interrupted + timedOut.
  const started = Date.now();
  const timedOut = await runInSandbox({
    sandboxExecPath: isolation.sandboxExecPath,
    profile: HEGEL_SANDBOX_PROFILE,
    defines: [['WORK', workspace.work], ['TOOLS', workspace.toolsDir], ['BUN', bunBin]],
    command: bunBin,
    args: ['-e', 'await new Promise(() => {})'],
    cwd: workspace.repoDir,
    env: workspace.env,
    timeoutMs: 150,
  });
  assert.equal(timedOut.interrupted, true);
  assert.equal(timedOut.timedOut, true);
  assert.ok(Date.now() - started < 5000);

  // 2. Parent process exit triggers the process.once('exit') PGID reaper so detached sandbox children never survive host quit.
  const pidFile = join(workspace.work, 'child.pid');
  const sandboxModule = fileURLToPath(new URL('../src/cli/work/verification/sandbox.mjs', import.meta.url));
  const script = `
    import { checkIsolation, HEGEL_SANDBOX_PROFILE, runInSandbox } from ${JSON.stringify(sandboxModule)};
    const { sandboxExecPath } = checkIsolation();
    void runInSandbox({
      sandboxExecPath,
      profile: HEGEL_SANDBOX_PROFILE,
      defines: [['WORK', ${JSON.stringify(workspace.work)}], ['TOOLS', ${JSON.stringify(workspace.toolsDir)}], ['BUN', ${JSON.stringify(bunBin)}]],
      command: ${JSON.stringify(bunBin)},
      args: ['-e', 'import { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(pidFile)}, String(process.pid)); await new Promise(() => {});'],
      cwd: ${JSON.stringify(workspace.repoDir)},
      env: ${JSON.stringify(workspace.env)},
      timeoutMs: 60000,
    });
    const deadline = Date.now() + 5000;
    const { existsSync } = await import('node:fs');
    while (!existsSync(${JSON.stringify(pidFile)}) && Date.now() < deadline) {
      await new Promise(r => setTimeout(r, 25));
    }
    process.exit(0);
  `;
  const exited = spawnSync(process.execPath, ['-e', script], { encoding: 'utf8', timeout: 10000 });
  assert.equal(exited.status, 0, exited.stderr);
  assert.equal(existsSync(pidFile), true, 'sandboxed child started and wrote its pid');
  const childPid = Number(readFileSync(pidFile, 'utf8').trim());
  assert.ok(Number.isInteger(childPid) && childPid > 0);
  // Wait briefly for OS reaping of the SIGKILLed process group.
  let stillAlive = true;
  for (let i = 0; i < 40; i += 1) {
    try {
      process.kill(childPid, 0);
      await new Promise(r => setTimeout(r, 25));
    } catch (error) {
      if (error.code === 'ESRCH') {
        stillAlive = false;
        break;
      }
    }
  }
  assert.equal(stillAlive, false, 'detached sandbox child must be reaped when parent exits');
});
