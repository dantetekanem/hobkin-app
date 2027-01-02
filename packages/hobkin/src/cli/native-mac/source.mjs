import { isUtf8 } from 'node:buffer';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';

const MiB = 1024 * 1024;
const MAX_FILE = 8 * MiB;
const MAX_SOURCE = 128 * MiB; // < 192 MiB including base64, file records and framing
const MAX_PATHS = 25_000;
const MAX_RESULT = 32 * MiB;
const revisionId = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const digest = bytes => createHash('sha256').update(bytes).digest('hex');
function requireValid(ok, reason = 'Invalid native Mac source snapshot.') {
  if (!ok) throw Error(reason);
}

// Plain, bounded project paths. In particular no Git aliases, attributes, submodule metadata,
// dot-directories, platform-specific separators or alternate spellings of the runner's own folders.
const reserved = /^(?:node_modules|ops|operations|infra|infrastructure|deploy(?:ment)?s?|k8s|kubernetes|terraform|ansible|exports?|personal|private)(?:[._ -]|$)/i;
const sensitiveName = /(?:^|[ ._-])(?:env|credentials?|secrets?|passwords?|passwd|private[-_ ]?keys?|id_(?:rsa|dsa|ecdsa|ed25519)|service[-_ ]?accounts?|review[-_ ]?(?:stud(?:y|ies)|simulations?|lab)|personal[-_ ]?exports?)(?:[ ._-]|$)/i;
const privateData = /^(?:keys|tokens?|backups?|dumps?|logs?|(?:o?auth|api[-_]?keys?)(?:[-_][\w-]+)?)(?:\.(?:json|toml|ya?ml|xml|txt|csv|ini|conf|config))?$/i;
const privateType = /\.(?:pem|key|p12|pfx|jks|keystore|crt|cer|der|kdbx|gpg|asc|enc|mobileprovision|keychain(?:-db)?|tfstate|tfvars|sqlite\d*|db|dump|sql|log|bak|ofx|qfx|csv|xlsx?|zip|tar|gz|tgz|7z|rar|xz|bz2|bundle|pack)(?:\.|$)/i;
export function safeSourcePath(path) {
  if (typeof path !== 'string' || !path || path.length > 512 || /(?:^|\/)configs?\/(?:database|deploy|storage|master|production)(?:[./_-]|$)/i.test(path)) return false;
  if (/^(?:(?:data|samples|storage|log|tmp)\/|tests?\/fixtures\/(?:files|content)\/|docs\/(?:credential-rotation|scotiabank|wealthsimple|production-readiness|resend-delivery|pre-deploy))/i.test(path)) return false;
  const parts = path.split('/');
  return parts.length <= 48 && parts.every((part, index) => {
    if (index === parts.length - 1 && ['.gitignore', '.editorconfig'].includes(part)) return true;
    return /^[A-Za-z0-9_@()[\]+-][A-Za-z0-9_@()[\]+.,= -]{0,199}$/.test(part) && !/[ .]$/.test(part)
      && !reserved.test(part) && !sensitiveName.test(part) && !privateData.test(part) && !privateType.test(part);
  });
}

// A conservative detector, not a claim that all possible secrets can be identified by shape.
const secretShapes = [
  /-----BEGIN [A-Z0-9 ]*(?:PRIVATE KEY|PGP SECRET KEY BLOCK)-----/i,
  /(?:gh[pousr]_|github_pat_|glpat-|npm_|\bsk[-_]|xox[aboprs]-)[A-Za-z0-9_-]{12,}|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[\w-]{35}/,
  /\beyJ[\w-]{8,}\.[\w-]{8,}\.[\w-]{8,}|\b(?:Bearer|Basic)[ \t]+[A-Za-z0-9+/_=.-]{8,}/i,
  /:\/\/[^\s/@:]+:[^\s/@]+@/,
  /(?:^|[^a-z0-9])(?:password|passwd|pwd|secret|(?:access|refresh|auth)?token|api[-_ ]?key|access[-_ ]?key|authorization|private[-_ ]?key|client[-_ ]?secret)["']?[ \t]*[:=][ \t]*["'`](?!(?:Bearer )?\$\{)[^"'`\r\n]+/i,
  /(?:^|[\s?&])(?:[\w-]*[_-])?(?:password|passwd|pwd|secret|(?:access|refresh|auth)?token|api[-_]?key|access[-_]?key|authorization|private[-_]?key|clientSecret)[ \t]*[:=][ \t]*(?!string\b|undefined\b|null\b)[\w+/.=-]+(?=[ \t\r\n&#]|$)/i,
];
export function safeSourceBytes(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length > MAX_FILE) return false;
  const text = bytes.toString('latin1');
  if (secretShapes.some(pattern => pattern.test(text))) return false;
  if (!text.includes('\0')) return true;
  const compact = text.replaceAll('\0', ''); // UTF-16 and embedded NULs
  return !secretShapes.some(pattern => pattern.test(compact));
}

// Don't inherit a hook's GIT_DIR/index, a user's filters, tracing, credentials or a lazy network fetch.
// Do not expose stderr (possibly including the names or contents we specifically excluded).
function git(cwd, args, input, maxBuffer = 16 * MiB) {
  const env = { PATH: '/usr/bin:/bin', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0',
    GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' };
  return new Promise((resolve, reject) => {
    const failed = () => reject(Error('Git could not verify or prepare the native Mac source.'));
    const child = execFile('/usr/bin/git', ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', ...args],
      { cwd, env, encoding: 'buffer', maxBuffer, timeout: 30_000 }, (error, output) => error ? failed() : resolve(output));
    child.stdin.on('error', failed);
    child.stdin.end(input);
  });
}

function rows(bytes) {
  requireValid(isUtf8(bytes) && (!bytes.length || bytes.at(-1) === 0));
  const entries = bytes.toString().split('\0');
  entries.pop();
  requireValid(entries.length <= MAX_PATHS, 'Too many native Mac source paths.');
  return entries;
}

function record(path, mode, bytes) {
  return { path, mode, data: bytes.toString('base64'), sha256: digest(bytes) };
}

// Bind file digests, paths and modes to the captured revision. The transport supplies authenticity.
function manifest({ revision, omitted, files }) {
  const hash = createHash('sha256').update(JSON.stringify([revision, omitted]));
  for (const { path, mode, sha256 } of files) hash.update(JSON.stringify([path, mode, sha256]));
  return hash.digest('hex');
}

export async function captureSource(project, revision) {
  requireValid(isAbsolute(project) && revisionId(revision), 'Expected a project root and exact commit revision.');
  const root = realpathSync(project);
  const checkHead = async () => {
    const actual = await git(root, ['rev-parse', '--show-toplevel', '--verify', 'HEAD^{commit}']);
    requireValid(actual.toString() === `${root}\n${revision}\n`, 'Native Mac source must be the project root at the requested HEAD.');
  };
  await checkHead();
  const entries = rows(await git(root, ['ls-tree', '-rlz', '--full-tree', revision]));
  const selected = [];
  let total = 0;
  for (const entry of entries) {
    const match = /^(100644|100755) blob ([a-f0-9]{40}) +(\d+)\t(.*)$/s.exec(entry);
    if (!match) continue; // symlinks, gitlinks
    const [, mode, id, size, path] = match;
    if (!safeSourcePath(path) || Number(size) > MAX_FILE) continue;
    total += Number(size);
    requireValid(total <= MAX_SOURCE, 'Native Mac source exceeds the transfer limit.');
    selected.push({ path, mode, id, size: Number(size) });
  }
  const files = [];
  if (selected.length) {
    const output = await git(root, ['cat-file', '--batch'], selected.map(file => file.id + '\n').join(''), total + selected.length * 80);
    let cursor = 0;
    for (const { id, size, path, mode } of selected) {
      const header = `${id} blob ${size}\n`;
      requireValid(output.toString('ascii', cursor, cursor + header.length) === header);
      cursor += header.length;
      const bytes = output.subarray(cursor, cursor + size);
      cursor += size;
      requireValid(output[cursor++] === 10 && createHash('sha1').update(`blob ${size}\0`).update(bytes).digest('hex') === id);
      if (safeSourceBytes(bytes)) files.push(record(path, mode, bytes));
    }
    requireValid(cursor === output.length);
  }
  await checkHead();
  const source = { revision, omitted: entries.length - files.length, files };
  return { ...source, sha256: manifest(source) };
}

function validate(source) {
  requireValid(revisionId(source?.revision) && Number.isSafeInteger(source.omitted) && source.omitted >= 0
    && Array.isArray(source.files) && source.files.length + source.omitted <= MAX_PATHS);
  const names = new Set();
  let total = 0;
  for (const file of source.files) {
    requireValid(safeSourcePath(file?.path) && ['100644', '100755'].includes(file.mode) && typeof file.data === 'string'
      && file.data.length <= 4 * Math.ceil(MAX_FILE / 3) && !names.has(file.path.toLowerCase()));
    names.add(file.path.toLowerCase());
    const bytes = Buffer.from(file.data, 'base64');
    total += bytes.length;
    requireValid(total <= MAX_SOURCE && bytes.toString('base64') === file.data && digest(bytes) === file.sha256 && safeSourceBytes(bytes));
  }
  requireValid(source.sha256 === manifest(source));
}

function workspace(directory) {
  const stat = lstatSync(directory);
  requireValid(isAbsolute(directory) && stat.isDirectory() && stat.uid === process.getuid() && realpathSync(directory) === directory,
    'Expected an owned native Mac workspace directory.');
  return directory;
}

/** The original commit would include private metadata and excluded tree entries. Make an explicitly attributed, unrelated root instead. */
export async function prepareSource(directory, source) {
  const root = workspace(directory);
  requireValid(readdirSync(root).length === 0, 'Native Mac workspace is not empty.');
  validate(source);
  chmodSync(root, 0o700);
  for (const { path, mode, data } of source.files) {
    const file = join(root, path);
    mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
    writeFileSync(file, Buffer.from(data, 'base64'), { flag: 'wx', mode: 0o600 });
    chmodSync(file, mode === '100755' ? 0o755 : 0o644);
  }
  await git(root, ['init', '-q', '--template=', '-b', 'native-mac']);
  await git(root, ['add', '-f', '--all']);
  await git(root, ['-c', 'user.name=Hobkin', '-c', 'user.email=hobkin@localhost', 'commit', '-q', '--allow-empty', '--no-gpg-sign',
    '-m', `Filtered native Mac snapshot of ${source.revision}`]);
}

// Missing is a deletion; unsafe replacements (including a link at any ancestor) are never deliverable.
function workingFile(root, path, budget) {
  let file = root;
  let stat;
  try {
    for (const part of path.split('/')) {
      file = join(file, part);
      stat = lstatSync(file);
      if (stat.isSymbolicLink()) return null;
    }
  } catch (error) {
    if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return undefined;
    throw error;
  }
  if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 || stat.size > MAX_FILE) return null;
  requireValid(stat.size <= budget, 'Native Mac workspace exceeds the comparison limit.');
  // Darwin O_NOFOLLOW_ANY checks the entire path in open(2). Combining it with O_NOFOLLOW is invalid.
  const flags = constants.O_RDONLY | constants.O_NONBLOCK | (process.platform === 'darwin' ? 0x20000000 : constants.O_NOFOLLOW);
  const fd = openSync(file, flags);
  try {
    const opened = fstatSync(fd);
    requireValid(opened.isFile() && opened.nlink === 1 && opened.dev === stat.dev && opened.ino === stat.ino && opened.size === stat.size);
    const bytes = Buffer.alloc(stat.size);
    requireValid(readSync(fd, bytes, 0, bytes.length, 0) === bytes.length && fstatSync(fd).nlink === 1);
    return { bytes, mode: opened.mode & 0o100 ? '100755' : '100644' };
  } finally { closeSync(fd); }
}

/** The initial snapshot stays authoritative across turns, even if the agent stages, commits or resets. */
export async function collectChanges(directory, source) {
  const root = workspace(directory);
  validate(source);
  const metadata = join(root, '.git');
  requireValid(lstatSync(metadata).isDirectory());
  const listed = rows(await git(root, [`--git-dir=${metadata}`, `--work-tree=${root}`, 'ls-files', '-z', '--cached', '--others',
    '--exclude-standard', '--exclude=/.hobkin-scratch/', '--exclude=/.hobkin-evidence/']));
  const initial = new Map(source.files.map(file => [file.path, file]));
  return changedFiles(root, new Set([...initial.keys(), ...listed.filter(safeSourcePath)]), initial);
}

// A Home turn has no checkout to diff. Only enumerate its private output directory, never the remote workspace projects.
export function collectOutputs(directory) {
  const root = workspace(directory);
  const paths = [];
  let remaining = MAX_PATHS;
  function visit(parent) {
    const entries = readdirSync(join(root, parent), { withFileTypes: true });
    remaining -= entries.length;
    requireValid(remaining >= 0, 'Too many native Mac output paths.');
    for (const entry of entries) {
      const path = join(parent, entry.name);
      if (!safeSourcePath(path)) continue;
      if (entry.isDirectory()) visit(path);
      else if (entry.isFile()) paths.push(path);
    }
  }
  visit('');
  return changedFiles(root, paths, new Map());
}

function changedFiles(root, paths, initial) {
  const changes = [];
  let budget = MAX_SOURCE + MAX_RESULT;
  let encoded = 2;
  for (const path of [...paths].sort()) {
    const before = initial.get(path);
    const current = workingFile(root, path, budget);
    if (current === null || (!current && !before)) continue;
    if (current) {
      budget -= current.bytes.length;
      if (before?.mode === current.mode && before.sha256 === digest(current.bytes)) continue;
      if (!safeSourceBytes(current.bytes)) continue;
    }
    const kind = !current ? 'deleted' : before ? 'modified' : 'added';
    const change = { ...record(path, current?.mode ?? before.mode, current?.bytes ?? Buffer.alloc(0)), kind };
    encoded += JSON.stringify(change).length + 1;
    requireValid(changes.length < 4096 && encoded <= MAX_RESULT, 'Native Mac changes exceed the delivery limit.');
    changes.push(change);
  }
  return changes;
}
