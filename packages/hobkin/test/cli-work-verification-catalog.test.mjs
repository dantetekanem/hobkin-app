import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';
import { affected, catalogAt, readApprovals, setApproval } from '../src/cli/work/verification/catalog.mjs';
import { git, repository } from './helpers/work-fixture.mjs';

const MANIFEST = '_specs/properties.json';
const SPEC = '_specs/work/spec.md';
const TLA = '_specs/tla/work/Delivery.tla';
const CFG = TLA.replace(/\.tla$/, '.cfg');
const ADAPTER = 'tests/delivery.mjs';
const SUBJECT = 'src/send.js';
const binding = {
  id: 'no-double-send', rule: 'Retry never sends twice.', files: [SUBJECT],
  engine: 'hegel', adapter: ADAPTER, actions: ['restart', 'timeout'],
};
const annotation = ({ id, rule, files }) => `<!-- hobkin-property: ${JSON.stringify({ id, rule, files })} -->\n`;
const adapter = 'throw Error("catalog must not run the adapter");\nexport default () => true;\n';

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), 'hobkin-property-catalog-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const repo = repository(root, 'repo');
  const put = (path, text) => {
    const file = join(repo, path);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, text);
  };
  const commit = () => {
    git(repo, 'add', '.');
    git(repo, 'commit', '-qm', 'Property fixture');
    return git(repo, 'rev-parse', 'HEAD');
  };
  return { root, repo, put, commit };
}

test('catalog discovers proposals and overlays bindings only from the pinned commit', async t => {
  const { repo, put, commit } = setup(t);
  put(TLA, `---- MODULE Delivery ----\n\\* models: ${SUBJECT}, ../ignored.js\nSafe == TRUE\nEventually == TRUE\n====\n`);
  put(CFG, 'INVARIANT Safe\nPROPERTY Eventually\n');
  const example = annotation({ ...binding, id: 'example-only' });
  put(SPEC, ['```text', example, '```', '~~~', example, '~~~', '    ' + example, annotation(binding)].join('\n'));
  put(SUBJECT, 'old subject');
  const head = commit();
  put(MANIFEST, JSON.stringify([binding]));
  put(ADAPTER, adapter);
  const unbound = await catalogAt(repo, head);
  assert.equal(unbound.length, 3);
  assert.ok(unbound.every(rule => rule.engine === null && /^[0-9a-f]{64}$/.test(rule.digest)));
  const safe = unbound.find(rule => rule.source === TLA && rule.rule === 'Safe');
  assert.equal(safe.config, CFG);
  assert.deepEqual(safe.files, [SUBJECT]);
  assert.equal(affected(safe, [CFG]), true);
  assert.equal(affected(safe, ['elsewhere/Delivery.cfg']), false);

  const boundHead = commit();
  const bound = (await catalogAt(repo, boundHead)).find(rule => rule.id === binding.id);
  assert.equal(bound.engine, 'hegel');
  assert.equal(bound.source, SPEC);
  assert.deepEqual(bound.actions, binding.actions);
  assert.equal(bound.cases, 16);
  assert.equal(bound.steps, 6);
  for (const path of [MANIFEST, ADAPTER, SPEC, SUBJECT]) assert.equal(affected(bound, [path]), true, path);
  assert.equal(affected(bound, []), false);
  assert.equal(affected(bound, null), true);
  assert.equal(affected(bound, ['src/send.js.bak']), false);
  put(ADAPTER, 'dirt not in committed digest');
  assert.deepEqual((await catalogAt(repo, boundHead)).find(rule => rule.id === binding.id), bound);
  assert.deepEqual(await catalogAt(repo, head), unbound);

  put(ADAPTER, adapter);
  put(MANIFEST, JSON.stringify([binding, { ...binding, id: safe.id }]));
  const linked = (await catalogAt(repo, commit())).find(rule => rule.id === safe.id);
  assert.equal(linked.engine, 'hegel');
  assert.equal(linked.symbol, 'Safe');
  put(CFG, 'INVARIANT Safe\nPROPERTY Eventually\nCHECK_DEADLOCK FALSE\n');
  const modified = (await catalogAt(repo, commit())).find(rule => rule.id === safe.id);
  assert.equal(modified.id, safe.id);
  assert.notEqual(modified.digest, linked.digest);
});

test('approval digest binds each declaration and its inputs but not subject bytes or unrelated rules', async t => {
  const { repo, put, commit } = setup(t);
  const browser = { id: 'browser', rule: 'Render a result.', files: [SUBJECT], engine: 'bombadil', adapter: 'tests/browser.ts', fixture: 'tests/browser.html', traceFile: 'tests/browser.bin' };
  put(MANIFEST, JSON.stringify([binding, browser]));
  put(ADAPTER, adapter);
  put(browser.adapter, 'export {}');
  put(browser.fixture, '<p>a</p>');
  put(browser.traceFile, 'synthetic recorded steps');
  put(SUBJECT, 'one');
  const digests = async head => Object.fromEntries((await catalogAt(repo, head)).map(rule => [rule.id, rule.digest]));
  const old = await digests(commit());
  put(SUBJECT, 'two');
  put(MANIFEST, JSON.stringify([browser, binding], null, 2));
  assert.deepEqual(await digests(commit()), old);
  put(browser.fixture, '<p>b</p>');
  const next = await digests(commit());
  assert.equal(next[binding.id], old[binding.id]);
  assert.notEqual(next.browser, old.browser);
  put(browser.traceFile, 'changed steps');
  const changedTrace = await digests(commit());
  assert.notEqual(changedTrace.browser, next.browser);
  put(ADAPTER, `${adapter}// committed edit\n`);
  const edited = await digests(commit());
  assert.notEqual(edited[binding.id], next[binding.id]);
  assert.equal(edited.browser, changedTrace.browser);
});

test('catalog rejects mutable refs, unsafe paths, invalid bounds and non-regular committed bindings', async t => {
  const { repo, put, commit } = setup(t);
  put(ADAPTER, adapter);
  await assert.rejects(catalogAt(repo, 'HEAD'), /commit/i);
  for (const invalid of [
    { id: '__proto__' }, { id: 'parent/../child' }, { files: ['../src/send.js'] },
    { files: ['src/*.js'] }, { files: ['src/.git/config'] }, { adapter: ':(!literal)test.mjs' }, { adapter: 'missing.mjs' },
    { cases: 0 }, { cases: 101 }, { steps: 31 }, { steps: '6' }, { estimateMs: 1.2 },
    { actions: ['timeout', {}] }, { actions: null }, { files: [] }, { extra: true },
  ]) {
    put(MANIFEST, JSON.stringify([{ ...binding, ...invalid }]));
    await assert.rejects(catalogAt(repo, commit()), /catalog/i);
  }
  put(MANIFEST, JSON.stringify([binding, binding]));
  await assert.rejects(catalogAt(repo, commit()), /duplicate/i);
  put(MANIFEST, JSON.stringify([binding]));
  rmSync(join(repo, ADAPTER));
  symlinkSync('../src/send.js', join(repo, ADAPTER));
  await assert.rejects(catalogAt(repo, commit()), /regular/i);
  rmSync(join(repo, ADAPTER));
  put(ADAPTER, Buffer.alloc(1024 * 1024 + 1));
  await assert.rejects(catalogAt(repo, commit()), /size/i);
});

test('read and write approvals are local, explicit, digest-only and do not follow symlinks', t => {
  const { root } = setup(t);
  const slug = 'work-mode';
  const file = join(root, 'work', slug, 'verification-approvals.json');
  const record = { ...binding, digest: 'a'.repeat(64) };
  assert.deepEqual(readApprovals(root, slug), {});
  assert.equal(existsSync(file), false);
  assert.throws(() => setApproval(root, slug, { ...record, engine: null }, true));
  assert.throws(() => setApproval(root, slug, record, 'yes'));
  assert.throws(() => setApproval(root, '../other', record, true));
  setApproval(root, slug, record, true);
  assert.deepEqual(readApprovals(root, slug), { [record.id]: record.digest });
  assert.deepEqual(readApprovals(root, 'other'), {});
  const competingWriter = new DatabaseSync(join(dirname(file), 'verification-approvals.lock.sqlite'));
  try {
    competingWriter.exec('BEGIN IMMEDIATE');
    assert.throws(() => setApproval(root, slug, record, false), /busy/i);
    assert.deepEqual(readApprovals(root, slug), { [record.id]: record.digest });
  } finally { competingWriter.close(); }
  setApproval(root, slug, record, false);
  assert.deepEqual(readApprovals(root, slug), {});
  rmSync(file);
  const elsewhere = join(root, 'outside.json');
  writeFileSync(elsewhere, JSON.stringify({ [record.id]: record.digest }));
  symlinkSync(elsewhere, file);
  assert.deepEqual(readApprovals(root, slug), {});
  assert.throws(() => setApproval(root, slug, record, true));
  rmSync(file);
  rmSync(dirname(file), { recursive: true });
  symlinkSync(root, dirname(file));
  assert.deepEqual(readApprovals(root, slug), {});
  assert.throws(() => setApproval(root, slug, record, true));
  assert.equal(existsSync(join(root, 'verification-approvals.json')), false);
});
