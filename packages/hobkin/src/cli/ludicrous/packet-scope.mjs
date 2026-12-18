import { execFileSync } from 'node:child_process';
import { posix } from 'node:path';
import { assertPlan, PLAN_FILE, trailsOf } from './areas.mjs';
import { JOB_ID, PACKET, REVISION, sha256, validProfile } from '../pool/protocol.mjs';

export { PACKET as PACKET_PROFILE };
export const packetHash = packet => sha256(JSON.stringify(packet));
export const trailOf = (area, packet) => `${trailsOf(area)}/${packet}.md`;
export const queueFile = area => `${trailsOf(area)}/queue.jsonl`;
export const within = (path, parent) => path === parent || path.startsWith(`${parent}/`);
export function overlaps(a, b) {
  const [left, right] = [a, b].map(path => posix.normalize(path).replace(/\/$/, '').toLowerCase());
  return [left, right].some(path => path === '.' || path === '..' || path.startsWith('../') || posix.isAbsolute(path)) || within(left, right) || within(right, left);
}
export const check = (ok, why) => { if (!ok) throw Error(why); };

// No inherited alternate index, worktree or object store. Never run repository hooks or an external diff for a result.
export const packetGitEnv = () => ({ ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', GIT_NO_REPLACE_OBJECTS: '1', GIT_OPTIONAL_LOCKS: '0' });
export const packetGitArgs = ['--literal-pathspecs', '-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false'];
export function gitAt(folder, args, { env = {}, input, maxBuffer = 4 * 1024 * 1024 } = {}) {
  return execFileSync('git', [...packetGitArgs, ...args], { cwd: folder, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'],
    maxBuffer, timeout: 30_000, env: { ...packetGitEnv(), ...env } });
}
export const headOf = folder => gitAt(folder, ['rev-parse', '--verify', 'HEAD^{commit}']).trim();
export const onBranch = (folder, branch) => check(gitAt(folder, ['symbolic-ref', '-q', 'HEAD']).trim() === `refs/heads/${branch}`, 'The checkout is no longer on the approved run branch.');

export function assertPacketId(area, packet) {
  check(typeof area === 'string' && /^[a-z0-9][a-z0-9-]{0,40}$/.test(area) && typeof packet === 'string'
    && /^[a-z0-9][a-z0-9-]{0,90}$/.test(packet) && packet.startsWith(`${area}-`), 'Unsafe packet or area ID.');
}

// Remote proposals deliberately support plain project paths, not Git pathspecs, control files, or platform aliases.
export function safeProjectPath(path) {
  check(typeof path === 'string' && path.length <= 512 && path.split('/').every(part => /^[a-zA-Z0-9_][a-zA-Z0-9_ .+-]*$/.test(part)
    && !/[ .]$/.test(part)) && !within(path.toLowerCase(), '_specs'), `Unsafe or reserved packet path: ${path}.`);
  return path;
}

function readCommittedBlobs(folder, revision, paths) {
  const uniquePaths = [...new Set(paths)];
  const listed = uniquePaths.length ? gitAt(folder, ['ls-tree', '-z', revision, '--', ...uniquePaths]) : '';
  const entries = new Map();
  for (const row of listed.split('\0')) {
    if (!row) continue;
    const tab = row.indexOf('\t');
    if (tab < 0) continue;
    const [mode, type, sha] = row.slice(0, tab).split(' ');
    entries.set(row.slice(tab + 1), { mode, type, sha });
  }
  const shas = [];
  const seenShas = new Set();
  for (const path of uniquePaths) {
    const entry = entries.get(path);
    if (entry?.mode === '100644' && entry.type === 'blob' && !seenShas.has(entry.sha)) {
      seenShas.add(entry.sha);
      shas.push(entry.sha);
    }
  }
  const contents = new Map();
  if (shas.length) {
    const raw = execFileSync('git', [...packetGitArgs, 'cat-file', '--batch'], {
      cwd: folder,
      input: `${shas.join('\n')}\n`,
      stdio: ['pipe', 'pipe', 'pipe'],
      maxBuffer: Math.max(4 * 1024 * 1024, 4 * 1024 * 1024 * Math.min(shas.length, 16)),
      timeout: 30_000,
      env: packetGitEnv(),
    });
    let offset = 0;
    for (const sha of shas) {
      const nl = raw.indexOf(0x0a, offset);
      check(nl >= 0, 'Unexpected git cat-file output.');
      const header = raw.subarray(offset, nl).toString('utf8');
      const parts = header.split(' ');
      const size = Number(parts[2]);
      check(parts[1] === 'blob' && Number.isSafeInteger(size) && size >= 0, 'Unexpected git cat-file object.');
      const bodyStart = nl + 1;
      const bodyEnd = bodyStart + size;
      contents.set(sha, raw.subarray(bodyStart, bodyEnd).toString('utf8'));
      offset = bodyEnd + 1;
    }
  }
  return path => {
    const entry = entries.get(path);
    check(entry?.mode === '100644' && entry.type === 'blob', `${path} must be a committed regular file.`);
    return contents.get(entry.sha);
  };
}

export function packetAt(folder, revision, area, id) {
  assertPacketId(area, id);
  check(REVISION.test(revision), 'A packet needs an exact committed revision.');
  const blob = path => {
    check(gitAt(folder, ['ls-tree', revision, '--', path]).startsWith('100644 blob '), `${path} must be a committed regular file.`);
    return gitAt(folder, ['show', `${revision}:${path}`]);
  };
  const plan = assertPlan(JSON.parse(blob(PLAN_FILE)));
  const own = plan.areas.find(each => each.id === area);
  check(own && !plan.mcpServers?.length, 'External packet workers require a planned area and do not provide MCP servers.');
  const specPath = `_specs/${area}/spec.md`;
  const depPaths = (own.depends ?? []).map(dependency => `${trailsOf(dependency)}/status.json`);
  const queuePath = queueFile(area);
  const batched = readCommittedBlobs(folder, revision, [specPath, ...depPaths, queuePath]);
  check(batched(specPath).trim(), 'The area spec has not been committed.');
  for (const [i, dependency] of (own.depends ?? []).entries()) {
    const status = JSON.parse(batched(depPaths[i]));
    check(status.contracts === true || status.done === true, `The contracts of ${dependency} have not been committed.`);
  }
  const last = batched(queuePath).trim().split('\n').filter(Boolean).map(line => JSON.parse(line)).findLast(each => each.id === id);
  check(last && !last.cancelled && Array.isArray(last.paths) && last.paths.length && last.paths.length <= 128, `${id} has no active committed packet with bounded paths.`);
  const packet = { ...last, area };
  const reserved = plan.areas.flatMap(each => each.leaderPaths ?? []);
  for (const path of packet.paths) {
    safeProjectPath(path);
    check(!reserved.some(leaderPath => typeof leaderPath !== 'string' || overlaps(path, leaderPath)), `${path} is reserved for a local leader.`);
  }
  return { plan, packet };
}

export function assertAttempt(profile, jobId) {
  check(profile?.kind === PACKET && JOB_ID.test(jobId) && validProfile(profile, jobId), 'The result is not this typed packet attempt.');
  assertPacketId(profile.area, profile.packet);
}
