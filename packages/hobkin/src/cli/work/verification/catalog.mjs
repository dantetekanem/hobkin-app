import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { promisify } from 'node:util';
import { atomicJson } from '../../config.mjs';
import { readCfg, readSpec } from '../../proof/spec.mjs';
import { paths, slugOf } from '../store.mjs';

const MANIFEST = '_specs/properties.json';
const APPROVALS = 'verification-approvals.json';
const MAX_BLOB = 1024 * 1024;
const MAX_BYTES = 12 * MAX_BLOB;
const MAX_BINDINGS = 128;
const MAX_PROPOSALS = 2048;
const MAX_PATHS = 64;
const OID = /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/;
const DIGEST = /^[a-f0-9]{64}$/;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,95}$/;
const SYMBOL = /^[A-Za-z_][A-Za-z0-9_]{0,63}$/;
const TLA = /^_specs\/tla\/.+\.tla$/;
const PRODUCT = /^_specs\/[^/]+\/spec\.md$/;
const ANNOTATION = /^ {0,3}<!-- hobkin-property:\s*(.*?)\s*-->[\t ]*$/;
const BASE_KEYS = ['id', 'rule', 'files'];
const BINDING_KEYS = [...BASE_KEYS, 'engine', 'adapter', 'fixture', 'traceFile', 'actions', 'cases', 'steps', 'estimateMs'];
const run = promisify(execFile);
const decoder = new TextDecoder('utf-8', { fatal: true });
const invalid = why => Error(`Verification catalog: ${why}`);
const hex = value => createHash('sha256').update(value).digest('hex');
const digestOf = (...parts) => hex(JSON.stringify(['work-verification-v1', ...parts]));
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const identifier = value => typeof value === 'string' && ID.test(value) && !Object.hasOwn(Object.prototype, value);
const namedEngine = value => value === 'hegel' || value === 'bombadil';
const integer = (value, min, max) => Number.isSafeInteger(value) && value >= min && value <= max;
const plain = entry => entry?.type === 'blob' && (entry.mode === '100644' || entry.mode === '100755');

// Use portable literal names, not Git pathspecs, absolute paths, directory traversals, or filesystem aliases of .git.
const filePath = value => typeof value === 'string' && value.length <= 240 && value.split('/').every(part =>
  /^[\w.@+-]+$/.test(part) && !part.endsWith('.') && part.toLowerCase() !== '.git');
const subjectPaths = values => [...new Set(values.filter(filePath))].slice(0, MAX_PATHS);
const listOf = (value, max, item) => Array.isArray(value) && value.length <= max && value.every(item) && new Set(value).size === value.length;

async function git(repo, args, input) {
  // Never consult replacement refs or let a partial clone fetch from a remote as a side effect of a read.
  const result = run('git', ['-C', repo, '-c', 'core.fsmonitor=false', '--literal-pathspecs', ...args], {
    encoding: 'buffer', maxBuffer: MAX_BYTES + MAX_BLOB,
    env: { PATH: process.env.PATH, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1',
      GIT_NO_REPLACE_OBJECTS: '1', GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
  });
  if (input !== undefined) {
    const stdin = result.child.stdin;
    stdin.on('error', () => {}); // An early Git failure is reported by execFile.
    stdin.end(input);
  }
  return (await result).stdout;
}

async function entriesAt(repo, head, names) {
  const output = await git(repo, ['ls-tree', '-rlz', '--full-tree', head, '--', ...names]);
  const entries = new Map();
  for (const line of output.toString('utf8').split('\0')) {
    if (!line) continue;
    const match = /^(\d+) (\w+) ([0-9a-f]+) +([\d-]+)\t([\s\S]+)$/.exec(line);
    if (!match) throw invalid('unexpected Git tree entry');
    const [, mode, type, oid, size, path] = match;
    if (filePath(path)) entries.set(path, { mode, type, oid, size: Number(size) });
  }
  return entries;
}

// Use one cat-file batch per phase. Check sizes from the tree before asking Git to materialize any bytes.
async function readBlobs(repo, entries, budget) {
  const wanted = new Map();
  for (const [path, entry] of entries) {
    if (!plain(entry) || !OID.test(entry.oid)) throw invalid(`${path} must be a committed regular file`);
    if (!integer(entry.size, 0, MAX_BLOB)) throw invalid(`${path} exceeds the file size limit`);
    if (!wanted.has(entry.oid)) budget.bytes += entry.size;
    wanted.set(entry.oid, entry.size);
  }
  if (budget.bytes > MAX_BYTES) throw invalid('committed inputs exceed the total size limit');
  if (!wanted.size) return new Map();
  const bytes = await git(repo, ['cat-file', '--batch'], `${[...wanted.keys()].join('\n')}\n`);
  const blobs = new Map();
  let offset = 0;
  for (const [oid, size] of wanted) {
    const end = bytes.indexOf(10, offset);
    if (end < 0 || bytes.toString('ascii', offset, end) !== `${oid} blob ${size}` || bytes[end + size + 1] !== 10) {
      throw invalid('unexpected Git blob response');
    }
    blobs.set(oid, bytes.subarray(end + 1, end + size + 1));
    offset = end + size + 2;
  }
  if (offset !== bytes.length) throw invalid('unexpected extra Git blob data');
  return new Map([...entries].map(([path, { oid }]) => [path, blobs.get(oid)]));
}

// Stage only the approved file list. Never copy the entire repository, follow symlinks, or run filters.
export async function committedInputs(repo, head, names) {
  if (!OID.test(head) || !names.length || !names.every(filePath)) throw invalid('invalid pinned inputs');
  const type = await git(repo, ['cat-file', '-t', head]);
  if (type.toString('ascii') !== 'commit\n') throw invalid('head must identify a commit');
  const paths = [...new Set(names)];
  const tree = await entriesAt(repo, head, paths);
  return readBlobs(repo, paths.map(path => [path, tree.get(path)]), { bytes: 0 });
}

export function declaration(value, where, bound) {
  const allowed = bound ? BINDING_KEYS : BASE_KEYS;
  if (!record(value) || !Object.keys(value).every(key => allowed.includes(key)) || !identifier(value.id) ||
    typeof value.rule !== 'string' || !value.rule.trim() || value.rule.length > 512 || /[\u0000-\u001f\u007f]/.test(value.rule) ||
    !listOf(value.files, MAX_PATHS, filePath) || !value.files.length) throw invalid(`invalid declaration in ${where}`);
  const { id, rule, files } = value;
  if (!bound) return { id, rule, files };
  const { engine, adapter, fixture, traceFile, actions, cases = 16, steps = 6, estimateMs } = value;
  if (!namedEngine(engine) || !filePath(adapter) ||
    (estimateMs !== undefined && !integer(estimateMs, 1, Number.MAX_SAFE_INTEGER))) throw invalid(`invalid binding in ${where}`);
  const common = { id, rule, files, engine, adapter, ...(estimateMs !== undefined ? { estimateMs } : {}) };
  if (engine === 'bombadil') {
    if (!/\.[cm]?ts$/.test(adapter) || !filePath(fixture) || !/\.html?$/.test(fixture) ||
      !filePath(traceFile) || !/\.bin$/.test(traceFile) || actions !== undefined || value.cases !== undefined || value.steps !== undefined) {
      throw invalid(`expected a browser specification, local HTML fixture and finite .bin trace in ${where}`);
    }
    return { ...common, fixture, traceFile };
  }
  if (!/\.[cm]?[jt]s$/.test(adapter) || fixture !== undefined || traceFile !== undefined ||
    !integer(cases, 1, 100) || !integer(steps, 1, 30) ||
    (actions !== undefined && !listOf(actions, MAX_PATHS, identifier))) throw invalid(`invalid Hegel binding in ${where}`);
  return { ...common, ...(actions !== undefined ? { actions } : {}), cases, steps };
}

function json(text, where) {
  try { return JSON.parse(text); }
  catch { throw invalid(`invalid JSON in ${where}`); }
}

function add(proposals, proposal) {
  if (proposals.has(proposal.id)) throw invalid(`duplicate proposal id ${proposal.id}`);
  if (proposals.size >= MAX_PROPOSALS) throw invalid('too many proposals');
  proposals.set(proposal.id, proposal);
}

// Documentation can demonstrate a declaration. Only a standalone comment outside code is a proposal.
function* annotations(markdown) {
  if (!markdown.includes('<!-- hobkin-property:')) return;
  let fence = '';
  for (const line of markdown.split(/\r?\n/)) {
    const marker = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) fence = '';
    } else if (marker) fence = marker[1];
    else {
      const match = ANNOTATION.exec(line);
      if (match) yield match[1];
    }
  }
}

async function readCatalog(repo, head) {
  const type = await git(repo, ['cat-file', '-t', head]);
  if (type.toString('ascii') !== 'commit\n') throw invalid('head must identify a commit');
  const specTree = await entriesAt(repo, head, ['_specs']);
  const specEntries = new Map();
  for (const [path, entry] of specTree) {
    if (path === MANIFEST || PRODUCT.test(path) || TLA.test(path)) specEntries.set(path, entry);
    if (TLA.test(path)) {
      const cfg = path.replace(/\.tla$/, '.cfg');
      if (specTree.has(cfg)) specEntries.set(cfg, specTree.get(cfg));
    }
  }
  const budget = { bytes: 0 };
  const specs = await readBlobs(repo, specEntries, budget);
  const proposals = new Map();
  for (const [source, bytes] of specs) {
    if (TLA.test(source)) {
      const config = source.replace(/\.tla$/, '.cfg');
      const cfg = specs.get(config);
      if (!cfg) continue;
      const { module, models, definitions } = readSpec(decoder.decode(bytes));
      if (!module) continue;
      const files = subjectPaths(models);
      const { invariants, properties } = readCfg(decoder.decode(cfg));
      const words = new Map(definitions.map(({ name, words }) => [name, words]));
      const [sourceHash, cfgHash] = [hex(bytes), hex(cfg)];
      for (const [kind, names] of [['invariant', invariants], ['property', properties]]) {
        const prefix = hex(`${source}\0${kind}`).slice(0, 16);
        for (const symbol of new Set(names.filter(name => SYMBOL.test(name)))) {
          const id = `tla-${prefix}-${symbol}`;
          const rule = words.get(symbol)?.slice(0, 512) || symbol;
          add(proposals, { id, rule, files, engine: null, source, config, kind, symbol,
            digest: digestOf(id, source, sourceHash, config, cfgHash) });
        }
      }
    } else if (PRODUCT.test(source)) {
      for (const annotation of annotations(decoder.decode(bytes))) {
        const proposal = declaration(json(annotation, source), source, false);
        add(proposals, { ...proposal, engine: null, source, digest: digestOf(proposal, source, hex(bytes)) });
      }
    }
  }
  if (!specs.has(MANIFEST)) return [...proposals.values()];

  const manifest = json(decoder.decode(specs.get(MANIFEST)), MANIFEST);
  if (!Array.isArray(manifest) || manifest.length > MAX_BINDINGS) throw invalid('manifest must be a bounded array of bindings');
  const bindings = new Map();
  const inputs = new Set();
  for (const [index, value] of manifest.entries()) {
    const binding = declaration(value, `${MANIFEST} entry ${index + 1}`, true);
    if (bindings.has(binding.id)) throw invalid(`duplicate binding id ${binding.id}`);
    bindings.set(binding.id, binding);
    inputs.add(binding.adapter);
    if (binding.fixture) inputs.add(binding.fixture);
    if (binding.traceFile) inputs.add(binding.traceFile);
  }
  const inputTree = inputs.size ? await entriesAt(repo, head, [...inputs]) : new Map();
  const executable = await readBlobs(repo, [...inputs].map(path => [path, inputTree.get(path)]), budget);
  for (const [id, binding] of bindings) {
    const proposal = proposals.get(id);
    proposals.set(id, { ...proposal, ...binding,
      digest: digestOf(binding, proposal?.digest ?? null, hex(executable.get(binding.adapter)),
        binding.fixture ? [hex(executable.get(binding.fixture)), hex(executable.get(binding.traceFile))] : null) });
  }
  return [...proposals.values()];
}

/** Inspect a commit's blobs, never its checkout or checked-in programs. */
export async function catalogAt(repo, head) {
  if (typeof head !== 'string' || !OID.test(head)) throw invalid('head must be a full commit object ID');
  try { return await readCatalog(repo, head); }
  catch (error) {
    if (error?.message?.startsWith('Verification catalog:')) throw error;
    throw invalid('could not read the pinned commit');
  }
}

/** Missing path knowledge means all rules are candidates; an empty diff means none. */
export function affected(rule, changedPaths) {
  if (changedPaths === null) return true;
  const tracked = new Set([MANIFEST, ...rule.files, rule.source, rule.config, rule.adapter, rule.fixture, rule.traceFile].filter(Boolean));
  return changedPaths.some(path => tracked.has(path));
}

function approvalFile(root, slug, create) {
  if (typeof slug !== 'string' || !slug || slug !== slugOf(slug)) throw Error('Invalid verification project slug.');
  const { directory } = paths(root, slug);
  for (const parent of [dirname(directory), directory]) {
    let stat = lstatSync(parent, { throwIfNoEntry: false });
    if (!stat && create) {
      mkdirSync(parent, { recursive: true, mode: 0o700 });
      stat = lstatSync(parent);
    }
    if (!stat) return null;
    if (!stat.isDirectory()) throw Error('Verification approvals must be in a local project directory.');
  }
  return join(directory, APPROVALS);
}

function approvalsFrom(file) {
  if (!file) return {};
  let fd;
  try { fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); }
  catch (error) { if (error?.code === 'ENOENT') return {}; else throw error; }
  try {
    const stat = fstatSync(fd);
    const { size } = stat;
    if (!stat.isFile() || stat.nlink !== 1 || size > MAX_BLOB) throw Error('Invalid verification approvals file.');
    const bytes = Buffer.alloc(size + 1);
    let offset = 0;
    while (offset < bytes.length) {
      const n = readSync(fd, bytes, offset, bytes.length - offset, null);
      if (!n) break;
      offset += n;
    }
    if (offset !== size) throw Error('Verification approvals changed while reading.');
    const value = JSON.parse(decoder.decode(bytes.subarray(0, size)));
    if (!record(value) || !Object.entries(value).every(([id, digest]) => identifier(id) && typeof digest === 'string' && DIGEST.test(digest))) {
      throw Error('Invalid verification approvals data.');
    }
    return value;
  } finally { closeSync(fd); }
}

/** No committed setting or default can grant approval. Unreadable local state grants nothing. */
export function readApprovals(root, slug) {
  try { return approvalsFrom(approvalFile(root, slug, false)); }
  catch { return {}; }
}

// As with native configuration writes, hold an OS-backed lock across the read and atomic replacement.
// Without it, one process could restore a revoked approval while writing a different approval.
function withApprovalLock(file, edit) {
  const lock = file.replace(/\.json$/, '.lock.sqlite');
  const fd = openSync(lock, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.nlink !== 1) throw Error('Invalid verification approval lock file.');
  } finally { closeSync(fd); }
  const db = new DatabaseSync(lock);
  try {
    try { db.exec('PRAGMA busy_timeout = 0; BEGIN IMMEDIATE'); }
    catch (error) {
      if (error?.errcode === 5 || error?.errcode === 6) throw Error('Verification approvals are busy; try again.');
      throw error;
    }
    return edit();
  } finally { db.close(); }
}

/** Caller must already have authenticated explicit approval for this digest. */
export function setApproval(root, slug, rule, yes) {
  if (typeof yes !== 'boolean' || !identifier(rule?.id) ||
    (yes && (!namedEngine(rule.engine) || typeof rule.digest !== 'string' || !DIGEST.test(rule.digest)))) {
    throw Error('Verification approval requires a valid rule and digest.');
  }
  const file = approvalFile(root, slug, yes);
  if (!file) return {};
  return withApprovalLock(file, () => {
    const current = approvalsFrom(file);
    if (yes) current[rule.id] = rule.digest;
    else if (Object.hasOwn(current, rule.id)) delete current[rule.id];
    else return current;
    if (Buffer.byteLength(JSON.stringify(current, null, 2)) + 1 > MAX_BLOB) throw Error('Too many verification approvals.');
    atomicJson(file, current);
    return current;
  });
}
