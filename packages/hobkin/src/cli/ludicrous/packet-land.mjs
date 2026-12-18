import { spawn } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { JOB_ID, REVISION, sha256 } from '../pool/protocol.mjs';
import { assertPacketId, check, gitAt, headOf, onBranch, packetGitArgs, packetGitEnv, safeProjectPath, trailOf, within } from './packet-scope.mjs';

// A remote file-tool proposal is text. Refuse compressed binary bodies, links, gitlinks and mode changes.
const MAX_DIFF = 4 * 1024 * 1024;
const parts = output => output.split('\0').filter(Boolean);
const zeroOrFile = mode => ['000000', '100644', '100755'].includes(mode);
const difference = ['diff', '--binary', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames'];

function checkedTrail(text, { packet, attempt }) {
  const lines = text.split('\n');
  const section = title => {
    const at = lines.indexOf(`## ${title}`);
    return at >= 0 && lines.slice(at + 1).join('\n').split(/^## /m, 1)[0].trim();
  };
  check(lines[0]?.startsWith(`# ${packet} `) && lines.includes(`Packet-Attempt: ${attempt}`) && section('Did') && section('Tests'),
    'The changed packet trail must identify this attempt and describe the work and its tests.');
}

/** Apply only to a private index at the submitted base. Derive ownership and types from Git, never from the remote file list. */
function proposal(spec, patch, scratch, unfinished) {
  const { folder, revision, area, packet, paths, attempt } = spec;
  assertPacketId(area, packet);
  check(REVISION.test(revision) && JOB_ID.test(attempt) && paths?.length > 0 && paths.length <= 128, 'Invalid packet binding.');
  paths.forEach(safeProjectPath);
  check(patch && !patch.cut && patch.base === revision && Number.isSafeInteger(patch.bytes) && patch.bytes > 0 && patch.bytes <= MAX_DIFF,
    'The packet result has an invalid base, size or truncation.');
  const stat = lstatSync(patch.file);
  check(stat.isFile() && stat.nlink === 1 && stat.size === patch.bytes, 'The saved patch size does not match the result.');
  const bytes = readFileSync(patch.file);
  check(patch.sha256 === undefined || sha256(bytes) === patch.sha256, 'The stored packet no longer matches the authenticated result.');
  const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  check(body.startsWith('diff --git ') && body.endsWith('\n') && !body.includes('\0') && !/^GIT binary patch$/m.test(body), 'Expected a complete text proposal.');
  const env = { GIT_INDEX_FILE: join(scratch, 'proposal') };
  gitAt(folder, ['read-tree', revision], { env });
  gitAt(folder, ['apply', '--cached', '--whitespace=nowarn', '-'], { input: bytes, env });
  const raw = parts(gitAt(folder, ['diff', '--cached', '--raw', '-z', '--no-renames', '--no-ext-diff', revision], { env }));
  check(raw.length > 0 && raw.length <= 512 && raw.length % 2 === 0, 'The proposal needs a bounded set of actual changes.');
  const trail = trailOf(area, packet);
  const changed = [];
  const spellings = new Map();
  for (let i = 0; i < raw.length; i += 2) {
    const [oldMode, mode, , , status] = raw[i].slice(1).split(' ');
    const path = raw[i + 1];
    check(['A', 'M', 'D'].includes(status) && zeroOrFile(oldMode) && zeroOrFile(mode) && !(mode === '100755' && oldMode !== mode)
      && (status !== 'M' || oldMode === mode), 'A packet may only change regular files, without changing their executable mode.');
    check(path === trail || (safeProjectPath(path) && paths.some(own => within(path, own))), `The packet does not own ${path}.`);
    let prefix = '';
    for (const part of path.split('/')) {
      prefix = prefix ? `${prefix}/${part}` : part;
      check(!spellings.has(prefix.toLowerCase()) || spellings.get(prefix.toLowerCase()) === prefix, `Ambiguous packet paths: ${path}.`);
      spellings.set(prefix.toLowerCase(), prefix);
    }
    changed.push(path);
  }
  if (!unfinished) {
    check(changed.includes(trail), 'The packet did not write its trail.');
    checkedTrail(gitAt(folder, ['show', `:${trail}`], { env, maxBuffer: 128 * 1024 }), spec);
  }
  const tree = gitAt(folder, ['write-tree'], { env }).trim();
  return { changed, canonical: gitAt(folder, [...difference, revision, tree], { maxBuffer: MAX_DIFF }) };
}

/** A cancellation can keep an in-scope unfinished diff, never a commit. Recheck it at the resume revision before sending. */
export function recoveryPatch(spec, patch) {
  const scratch = mkdtempSync(join(tmpdir(), 'hobkin-packet-check-'));
  try { return proposal(spec, patch, scratch, true).canonical; }
  finally { rmSync(scratch, { recursive: true, force: true }); }
}

// Git's case-sensitive tree may otherwise select a different spelling on the Mac. Also refuse symlinks and hard links in the checkout.
function checkDisk(folder, path, dirCache) {
  let dir = folder;
  const names = path.split('/');
  for (const [i, name] of names.entries()) {
    let byLower = dirCache?.get(dir);
    if (!byLower) {
      byLower = new Map();
      for (const each of readdirSync(dir)) {
        const key = each.toLowerCase();
        const list = byLower.get(key);
        if (list) list.push(each);
        else byLower.set(key, [each]);
      }
      dirCache?.set(dir, byLower);
    }
    const aliases = byLower.get(name.toLowerCase()) ?? [];
    if (!aliases.length) {
      check(!lstatSync(join(dir, name), { throwIfNoEntry: false }), `Ambiguous checkout spelling for ${path}.`);
      return;
    }
    check(aliases.length === 1 && aliases[0] === name, `Ambiguous checkout spelling for ${path}.`);
    dir = join(dir, name);
    const stat = lstatSync(dir);
    check(i === names.length - 1 ? stat.isFile() && stat.nlink === 1 : stat.isDirectory(), `Unsafe checkout path ${path}.`);
  }
}

const ancestor = (folder, earlier, head) => {
  try { gitAt(folder, ['merge-base', '--is-ancestor', earlier, head]); return true; }
  catch (error) { if (error.status !== 1) throw error; return false; }
};
function matchesCheckout(folder, tree, paths) {
  const list = args => gitAt(folder, [...args, '--', ...paths]);
  return !list(['ls-files', '--unmerged', '-z']) && !list(['ls-files', '--others', '-z'])
    && !parts(list(['ls-files', '-v', '-z'])).some(row => !row.startsWith('H '))
    && !list(['diff', '--cached', '--name-only', '-z', '--no-ext-diff', tree]) && !list(['diff', '--name-only', '-z', '--no-ext-diff']);
}

/** Lock the exact branch AND its checkout. Git's --index refuses changed files rather than replacing them. A crash after updating the
 * checkout but before committing the ref is recovered only from the exact prepared tree recorded before this transaction. */
async function advance(folder, branch, parent, commit, updateCheckout) {
  const child = spawn('git', [...packetGitArgs, '-c', 'core.filesRefLockTimeout=1000', 'update-ref', '--stdin'], { cwd: folder, env: packetGitEnv(), stdio: ['pipe', 'pipe', 'pipe'] });
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  let error = '';
  child.stderr.setEncoding('utf8').on('data', text => { error += text; });
  child.stdin.on('error', () => {});
  const closed = new Promise((resolve, reject) => { child.once('error', reject); child.once('close', code => resolve(code)); });
  try {
    // Git also locks HEAD when updating its referent. Re-read it under that lock, never update an arbitrary HEAD.
    child.stdin.write(`start\nupdate refs/heads/${branch} ${commit} ${parent}\nprepare\n`);
    if ((await lines.next()).value !== 'start: ok' || (await lines.next()).value !== 'prepare: ok') {
      child.stdin.end();
      await closed;
      throw Object.assign(Error(`Git could not lock the approved checkout and branch: ${error.trim()}`), { retryLock: /cannot lock ref/.test(error) });
    }
    onBranch(folder, branch);
    updateCheckout();
    child.stdin.end('commit\n');
    check(await closed === 0, `Git could not finish the packet: ${error.trim()}`);
  } finally {
    if (!child.stdin.writableEnded) child.stdin.end(); // An uncommitted ref transaction aborts on EOF.
    await closed;
  }
}

function journalCommit({ folder, attempt }, receipt) {
  if (!receipt) return null;
  check(REVISION.test(receipt.commit) && REVISION.test(receipt.parent), 'Invalid packet landing journal.');
  const shown = gitAt(folder, ['show', '-s', '--format=%P%x00%B', receipt.commit]);
  const nul = shown.indexOf('\0');
  check(nul >= 0 && shown.slice(0, nul).trim() === receipt.parent
    && shown.slice(nul + 1).split('\n').includes(`Packet-Attempt: ${attempt}`), 'Invalid packet landing journal.');
  return receipt.commit;
}

/** Stop never advances a ref. If an interrupted transaction had already written the checkout, restore it only if it is still that exact tree. */
export async function abandonLanding({ receipt, patch, ...spec }) {
  const { folder, branch, paths, area, packet } = spec;
  const commit = journalCommit(spec, receipt);
  onBranch(folder, branch);
  const head = headOf(folder);
  if (ancestor(folder, commit, head)) return commit; // The packet actually landed before Stop.
  const owned = [...paths, trailOf(area, packet)];
  const scratch = mkdtempSync(join(tmpdir(), 'hobkin-packet-unwind-'));
  try {
    const { canonical, changed } = proposal(spec, patch, scratch, false);
    await advance(folder, branch, head, head, () => {
      checkedCheckoutPaths(folder, changed);
      if (matchesCheckout(folder, head, owned)) return;
      check(ancestor(folder, receipt.parent, head) && !gitAt(folder, ['diff', '--name-only', '--no-ext-diff', receipt.parent, head, '--', ...owned])
        && matchesCheckout(folder, commit, owned), 'The interrupted packet overlaps local edits. Its checkout was left untouched.');
      gitAt(folder, ['apply', '--reverse', '--index', '--whitespace=nowarn', '-'], { input: canonical });
    });
    return null;
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}

function checkedCheckoutPaths(folder, changed) {
  const dirCache = new Map();
  changed.forEach(path => checkDisk(folder, path, dirCache));
  for (const flags of [[], ['--cached']]) {
    const attrs = parts(gitAt(folder, ['check-attr', '-z', ...flags, 'filter', '--', ...changed]));
    check(attrs.every((item, i) => i % 3 !== 2 || ['unspecified', 'unset'].includes(item)), 'A packet cannot run a checkout filter.');
  }
}

export async function landPacket({ patch, remember, receipt, authorize, ...spec }) {
  const { folder, branch, revision, packet, area, attempt, paths } = spec;
  onBranch(folder, branch);
  const stored = journalCommit(spec, receipt);
  if (stored && REVISION.test(stored) && ancestor(folder, stored, headOf(folder))) return stored;
  authorize();
  const scratch = mkdtempSync(join(tmpdir(), 'hobkin-packet-land-'));
  try {
    const { canonical, changed } = proposal(spec, patch, scratch, false);
    const owned = [...paths, trailOf(area, packet)];
    for (let tries = 0; tries < 4; tries++) {
      onBranch(folder, branch);
      const parent = headOf(folder);
      check(ancestor(folder, revision, parent) && !gitAt(folder, ['diff', '--no-ext-diff', '--name-only', revision, parent, '--', ...owned]), 'An owned path changed since the packet revision.');
      const env = { GIT_INDEX_FILE: join(scratch, 'landing') };
      gitAt(folder, ['read-tree', parent], { env });
      gitAt(folder, ['apply', '--cached', '--whitespace=nowarn', '-'], { env, input: canonical });
      const tree = gitAt(folder, ['write-tree'], { env }).trim();
      let recovering = false;
      if (receipt?.parent === parent && REVISION.test(stored ?? '')) {
        const [storedTree, storedParent] = gitAt(folder, ['rev-parse', `${stored}^{tree}`, `${stored}^`]).trim().split('\n');
        recovering = storedTree === tree && storedParent === parent;
      }
      const who = 'hobkin Ludicrous', email = 'ludicrous@hobkin.invalid';
      const commit = recovering ? stored : gitAt(folder, ['commit-tree', tree, '-p', parent, '-m', `Land ${packet}\n\nPacket: ${packet}\nPacket-Attempt: ${attempt}`], {
        env: { GIT_AUTHOR_NAME: who, GIT_AUTHOR_EMAIL: email, GIT_COMMITTER_NAME: who, GIT_COMMITTER_EMAIL: email },
      }).trim();
      try {
        await advance(folder, branch, parent, commit, () => {
          authorize();
          checkedCheckoutPaths(folder, changed);
          if (recovering && matchesCheckout(folder, commit, owned)) return;
          check(matchesCheckout(folder, parent, owned), 'An owned path has staged, untracked or uncommitted changes.');
          remember({ parent, commit });
          gitAt(folder, ['apply', '--index', '--whitespace=nowarn', '-'], { input: canonical });
        });
        return commit;
      } catch (error) {
        if (!error.retryLock && headOf(folder) === parent) throw error;
      }
    }
    throw Error('The run branch kept moving; no packet was landed.');
  } finally { rmSync(scratch, { recursive: true, force: true }); }
}
