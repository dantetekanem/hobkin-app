import { lstatSync, realpathSync } from 'node:fs';
import { basename, join } from 'node:path';

// The host can only close its private pipe to the runner. It never gets a process list or a signal primitive.
export function endProgram(child) {
  child.stdin.end();
}

/** Only the host writes this pipe. Timeout, cancellation and host exit all close it. */
export function watchProgram(child, system, input) {
  input.once('end', guardProgram(child, system)).resume();
}

/** Check against the place made by the host, not a directory inferred from the environment. Never use either path to identify a process. */
export function isolated(at, env) {
  try {
    if (!basename(at).startsWith('hobkin-suite-') || realpathSync(at) !== at) return false;
    if (env.HOME !== join(at, 'home') || env.TMPDIR !== join(at, 'tmp')) return false;
    return [at, env.HOME, env.TMPDIR].every(path => {
      const stat = lstatSync(path);
      return stat.isDirectory() && stat.uid === process.getuid() && !(stat.mode & 0o077);
    });
  } catch {
    return false;
  }
}

const valid = pid => Number.isInteger(pid) && pid > 1 && pid <= 0x7fffffff;
const running = child => child.exitCode === null && child.signalCode === null;

/**
 * Only the single-use runner binds this, synchronously at spawn. XNU's unique id survives ordinary exec; the pid version may change on exec.
 * Candidate numbers are hints. Verify both ends of every edge by unique id, then address the kernel by audit token (pid + current version).
 * A process that disappears even between the last read and delivery cannot redirect the signal. No group, environment or pid-only fallback.
 */
export function guardProgram(child, system) {
  const { pid } = child;
  const { self, read, children, send } = system;
  const lookup = number => {
    if (!valid(number)) return null;
    const entry = read(number);
    if (entry?.pid !== number || !valid(entry.group) || typeof entry.id !== 'bigint' || entry.id <= 0n
      || !Number.isInteger(entry.version) || entry.version <= 0 || entry.version > 0xffffffff) return null;
    return { ...entry };
  };
  const under = (entry, parent) => entry && parent && entry.parent === parent.pid && entry.parentId === parent.id;
  const owner = lookup(self);
  const root = lookup(pid);
  let armed = system.isolated() === true && running(child) && under(root, owner) && root.group === pid && owner.group !== pid && root.id !== owner.id;

  return () => {
    if (!armed) return;
    armed = false;
    if (system.isolated() !== true || !running(child) || child.pid !== pid || lookup(self)?.id !== owner.id) return;
    const first = lookup(pid);
    if (!under(first, owner) || first.id !== root.id || first.group !== pid) return;

    const seen = new Set([self, owner.parent, pid]);
    const targets = [first];
    for (const parent of targets) {
      for (const number of children(parent.pid)) {
        if (seen.has(number)) continue;
        const entry = lookup(number);
        if (!under(entry, parent) || entry.group === owner.group) continue;
        seen.add(number);
        targets.push(entry);
      }
    }
    // Children first, while the original parent still exists. Recheck prior to delivery, including a possible reparent or exec.
    for (const target of targets.reverse()) {
      const current = lookup(target.pid);
      if (current?.id !== target.id || current.parentId !== target.parentId || current.parent !== target.parent
        || current.version !== target.version || current.group !== target.group) continue;
      const token = new Uint32Array(8);
      token[5] = target.pid;
      token[7] = target.version;
      try {
        send(token);
      } catch {
        // Gone or refused. Never retry with a weaker identity.
      }
    }
  };
}
