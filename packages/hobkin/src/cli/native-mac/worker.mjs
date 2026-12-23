import { lstatSync, mkdirSync, realpathSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { MacAgentError, runMacAgent } from './agent.mjs';
import { collectEvidence, digest, privateDirectory, readRegular } from './evidence.mjs';
import { collectChanges, collectOutputs, prepareSource } from './source.mjs';

const limit = 192 * 1024 * 1024;
const hex = /^[0-9a-f]{64}$/;
const uuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;
const create = path => mkdirSync(path, { mode: 0o700 });
const save = (file, data) => writeFileSync(file, data, { mode: 0o600, flag: 'wx' });
function receipt(folder, turn) {
  return JSON.parse(readRegular(join(folder, `turn-${turn}`, 'receipt.json'), 96 * 1024 * 1024));
}

// The peer, never the caller, supplies both paths. Bind follow-ups to the same folders without scanning Poetry.
function poetryIdentity(directory) {
  const poetry = join(homedir(), 'Poetry');
  const root = lstatSync(poetry), output = lstatSync(directory);
  if (!root.isDirectory() || root.uid !== process.getuid() || (root.mode & 0o022) || realpathSync(poetry) !== poetry) throw Error();
  return digest(JSON.stringify([poetry, root.dev, root.ino, directory, output.dev, output.ino]));
}

async function handle(request, signal) {
  const { v, thread, turn, key, revision, macHome, model, effort, relativeCwd, text, sessionId, op } = request;
  if (v !== 1 || !uuid.test(thread) || !hex.test(key) || !Number.isSafeInteger(turn) || turn < 1) throw Error();
  if (macHome === true) {
    if (revision !== null || request.source !== undefined || (op === 'start' && relativeCwd !== '.')) throw Error();
  } else if (macHome !== undefined || typeof revision !== 'string' || !/^[a-f0-9]{40}$/.test(revision)) throw Error();
  const base = join(homedir(), 'Hobkin-Lab'), folder = join(base, thread), attempt = join(folder, `turn-${turn}`);
  const identity = { v, thread, turn, key, revision, ...(macHome ? { macHome } : {}) };
  if (op === 'receipt') {
    privateDirectory(base); privateDirectory(folder); privateDirectory(attempt);
    const prior = receipt(folder, turn);
    if (prior.key !== key || prior.macHome !== macHome || prior.revision !== revision) throw Error();
    return prior;
  }
  if (op !== 'start' || typeof text !== 'string' || !text.trim() || text.length > 32768 || !/^gemini-[a-z0-9][a-z0-9._-]{0,120}$/.test(model)) throw Error();
  mkdirSync(base, { recursive: true, mode: 0o700 });
  privateDirectory(base);
  if (turn === 1) create(folder);
  privateDirectory(folder);
  // The atomic claim precedes execution. A duplicate cannot overwrite a receipt or start the agent again.
  create(attempt);
  const directory = join(folder, 'project'), evidence = join(directory, '.hobkin-evidence');
  const baseline = join(folder, 'source.json');
  let reply, phase = 'preparation';
  try {
    signal.throwIfAborted();
    let source, sourceId;
    if (turn === 1) {
      if (sessionId) throw Error();
      create(directory);
      if (macHome) {
        sourceId = poetryIdentity(directory);
      } else {
        source = request.source;
        if (!source || source.revision !== revision) throw Error();
        const saved = JSON.stringify(source);
        save(baseline, saved);
        sourceId = digest(saved);
        await prepareSource(directory, source);
      }
      create(join(directory, '.hobkin-scratch'));
    } else {
      const prior = receipt(folder, turn - 1);
      if (request.source !== undefined || !uuid.test(sessionId) || prior.sessionId !== sessionId || prior.revision !== revision
        || prior.macHome !== macHome || prior.status !== 'ok' || prior.model !== model || prior.effort !== effort || prior.relativeCwd !== relativeCwd) throw Error();
      privateDirectory(directory); privateDirectory(join(directory, '.hobkin-scratch'));
      sourceId = prior.sourceId;
      if (macHome) {
        if (poetryIdentity(directory) !== sourceId) throw Error();
      } else {
        const saved = readRegular(baseline, limit);
        if (digest(saved) !== sourceId) throw Error();
        source = JSON.parse(saved);
      }
    }
    create(evidence);
    signal.throwIfAborted();
    phase = 'execution';
    // SSH can die before the owned process group does. A different coordinator or a restart must
    // not borrow that slot. Never reclaim a stale claim by age or overwrite another turn's claim.
    const slot = join(base, '.agent-slot'), owner = thread + ':' + turn;
    try { save(slot, owner); } catch (error) {
      if (error.code === 'EEXIST') throw new MacAgentError('busy', 'The Mac is still reserved.');
      throw error;
    }
    let result, drained = false;
    try {
      result = await runMacAgent({ directory, relativeCwd, revision, macHome, model, effort, text, sessionId, signal });
      drained = true;
    } catch (error) {
      drained = error instanceof MacAgentError && error.code !== 'cleanup';
      if (!drained) throw new MacAgentError('cleanup');
      throw error;
    } finally {
      if (drained && readRegular(slot, 80).toString() === owner) unlinkSync(slot);
    }
    signal.throwIfAborted();
    phase = 'collection';
    privateDirectory(folder); privateDirectory(directory); privateDirectory(attempt);
    if (macHome && poetryIdentity(directory) !== sourceId) throw Error();
    const files = collectEvidence(evidence);
    renameSync(evidence, join(attempt, 'evidence'));
    const changes = macHome ? collectOutputs(directory) : await collectChanges(directory, source);
    signal.throwIfAborted();
    reply = { ...identity, status: 'ok', ...result, model, effort, relativeCwd, sourceId, projection: macHome ? null : source.sha256,
      omitted: macHome ? 0 : source.omitted, changes, evidence: files };
  } catch (error) {
    const code = error instanceof MacAgentError ? error.code : null;
    // Never acknowledge a stop if the owned agent group could still be running.
    reply = { ...identity, status: signal.aborted && code !== 'cleanup' ? 'stopped' : 'failed', phase, code };
  }
  privateDirectory(attempt);
  const encoded = JSON.stringify(reply);
  if (Buffer.byteLength(encoded) > 95 * 1024 * 1024) throw Error();
  save(join(attempt, 'receipt.json'), encoded);
  return reply;
}

// One SSH connection, one bounded assignment. Keep stdin open to own cancellation, including SSH disconnect.
const abort = new AbortController();
const stop = () => abort.abort();
process.on('SIGHUP', stop); process.on('SIGTERM', stop); process.on('SIGINT', stop);
process.stdin.on('end', stop).on('error', stop);
const chunks = [];
let received = 0, started = false;
process.stdin.on('data', chunk => {
  if (started) return stop();
  received += chunk.length;
  if (received > limit + 1) process.exit(65);
  const end = chunk.indexOf(10);
  if (end < 0) { chunks.push(chunk); return; }
  started = true;
  if (end < chunk.length - 1) stop();
  chunks.push(chunk.subarray(0, end));
  const line = Buffer.concat(chunks).toString('utf8');
  chunks.length = 0;
  Promise.resolve().then(() => handle(JSON.parse(line), abort.signal)).then(reply => {
    process.stdout.write(JSON.stringify(reply) + '\n', () => process.exit(0));
  }).catch(() => process.exit(65));
});
