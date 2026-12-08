import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, truncateSync, linkSync, symlinkSync, rmSync, realpathSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createHash } from 'node:crypto';
import { listProofRecords, readProofRecord } from '../src/cli/proof/inspect-store.mjs';
import { newRunId, openRecord, runFolder } from '../src/cli/proof/record.mjs';

const id = newRunId('Model.tla', new Date('2026-11-20T10:30:00Z'));
const other = newRunId('Later.tla', new Date('2026-11-21T10:30:00Z'));
function fixture(t) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), 'hobkin-proof-inspect-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const home = join(directory, 'home');
  mkdirSync(home);
  return { directory, home };
}

const unavailable = id => ({ id, status: 'unavailable', result: null });

test('list and exact reads preserve saved records and report unfinished without reading events or pid', async t => {
  const { home } = fixture(t);
  assert.deepEqual(await listProofRecords(home), []);
  const run = openRecord(home, id, { project: 'one', spec: '/private/Model.tla' });
  const saved = run.finish({ outcome: 'holds' });
  const ongoing = openRecord(home, other, { project: 'two' });
  const events = join(ongoing.folder, 'events.jsonl');
  writeFileSync(events, 'not a complete event');
  assert.deepEqual(await listProofRecords(home), [
    { id: other, status: 'unfinished', result: null },
    { id, status: 'saved', result: saved },
  ]);
  assert.deepEqual(await readProofRecord(home, id), { id, status: 'saved', result: saved });
  assert.equal(readFileSync(events, 'utf8'), 'not a complete event');
  assert.equal(readFileSync(join(ongoing.folder, 'pid'), 'utf8'), `${process.pid}\n`);
  await assert.rejects(async () => readProofRecord(home, '../other'), /id/i);
  await assert.rejects(async () => readProofRecord(home, `${id}\n`), /id/i);
  await assert.rejects(async () => readProofRecord(home, newRunId('missing.tla')), /record|run/i);
});

test('unsafe directories, symlinks, hardlinks, mismatched ids and bad result files are never read as saved evidence', async t => {
  const { home, directory } = fixture(t);
  const outside = join(directory, 'outside');
  mkdirSync(outside);
  writeFileSync(join(outside, 'result.json'), JSON.stringify({ id }));
  mkdirSync(join(home, 'proofs'));
  const folder = runFolder(home, id);
  symlinkSync(outside, folder);
  assert.deepEqual(await listProofRecords(home), [unavailable(id)]);
  await assert.rejects(async () => readProofRecord(home, id), /run|record/i);
  rmSync(folder);
  mkdirSync(folder);
  const result = join(folder, 'result.json');
  symlinkSync(join(outside, 'result.json'), result);
  assert.deepEqual(await readProofRecord(home, id), unavailable(id));
  rmSync(result);
  linkSync(join(outside, 'result.json'), result);
  assert.deepEqual(await readProofRecord(home, id), unavailable(id));
  rmSync(result);
  for (const invalid of ['{', '[]', 'null', JSON.stringify({ id: other })]) {
    writeFileSync(result, invalid);
    assert.deepEqual(await readProofRecord(home, id), unavailable(id));
  }
  truncateSync(result, 128 * 1024 * 1024);
  assert.deepEqual(await readProofRecord(home, id), unavailable(id));
  rmSync(result);
  symlinkSync(join(outside, 'result.json'), join(folder, 'events.jsonl'));
  assert.deepEqual(await readProofRecord(home, id), unavailable(id));
  rmSync(join(home, 'proofs'), { recursive: true });
  symlinkSync(outside, join(home, 'proofs'));
  await assert.rejects(async () => listProofRecords(home), /proof/i);
  await assert.rejects(async () => readProofRecord(home, id), /proof/i);
});

test('verified migration selects only active data through canonical home aliases and refuses a broken fence', async t => {
  const { home, directory } = fixture(t);
  const migrationId = '11111111-1111-1111-1111-111111111111';
  const relative = `migration/${migrationId}/data`;
  const data = join(home, relative);
  mkdirSync(data, { recursive: true, mode: 0o700 });
  const controlRoot = join(directory, 'control');
  mkdirSync(controlRoot, { mode: 0o700 });
  const migration = { id: migrationId, destination: home, fingerprint: 'fingerprint' };
  const validationFields = { errors: [], ownership: { shutdownReceipt: 'receipt' }, artifacts: [], legacyFence: { controlRoot, migration } };
  const validationId = createHash('sha256').update(JSON.stringify(validationFields)).digest('hex');
  const validation = { id: validationId, ...validationFields };
  const activation = { version: 2, directory: relative, migrationId, fingerprint: migration.fingerprint, validationId };
  const journal = { version: 1, phase: 'verified', id: migrationId, manifest: { fingerprint: migration.fingerprint }, validation, activation, fence: { validationId, shutdownReceipt: 'receipt' } };
  const json = (path, value) => writeFileSync(path, JSON.stringify(value), { mode: 0o600 });
  json(join(home, 'migration', 'journal.json'), journal);
  json(join(home, 'active.json'), activation);
  json(join(controlRoot, 'fence.json'), { version: 1, ...migration });
  openRecord(home, other, {}).finish({ outcome: 'holds' });
  openRecord(data, id, {}).finish({ outcome: 'holds' });
  const alias = join(directory, 'alias');
  symlinkSync(home, alias);
  for (const selection of [home, data, alias]) {
    assert.deepEqual((await listProofRecords(selection)).map(record => record.id), [id]);
    assert.equal((await readProofRecord(selection, id)).status, 'saved');
  }
  rmSync(join(controlRoot, 'fence.json'));
  await assert.rejects(async () => listProofRecords(alias), /home|admission|verified/i);
});

test('incomplete migration cannot fall back to otherwise present proof records', async t => {
  const { home } = fixture(t);
  openRecord(home, id, {}).finish({ outcome: 'holds' });
  mkdirSync(join(home, 'migration'));
  await assert.rejects(async () => listProofRecords(home), /home|admission|verified/i);
});

test('bounded listing refuses aggregate result bytes, including unreadable JSON, rather than claiming completeness', async t => {
  const { home } = fixture(t);
  for (let n = 0; n < 5; n++) {
    const run = openRecord(home, newRunId(`Model${n}.tla`), {});
    const path = join(run.folder, 'result.json');
    writeFileSync(path, 'invalid');
    truncateSync(path, 7 * 1024 * 1024);
  }
  await assert.rejects(async () => listProofRecords(home), /byte limit/i);
});

test('bounded listing refuses an oversized directory instead of returning a partial inventory', async t => {
  const { home } = fixture(t);
  const folder = join(home, 'proofs');
  mkdirSync(folder);
  for (let n = 0; n < 4097; n++) writeFileSync(join(folder, `unrecognized-${n}`), '');
  await assert.rejects(async () => listProofRecords(home), /limit|too many/i);
});
