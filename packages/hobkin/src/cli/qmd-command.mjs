import { closeSync, openSync, readSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';

/** Finder doesn't read shell startup files. Prefer the caller's PATH, then the same places as setup. */
export function findQmd(env = process.env) {
  const home = env.HOME || homedir();
  const path = [env.PATH, join(env.BUN_INSTALL || join(home, '.bun'), 'bin'),
    join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin'].filter(Boolean).join(delimiter);
  return Bun.which('qmd', { PATH: path });
}

function needsNode(file) {
  let fd;
  try {
    fd = openSync(file, 'r');
    const head = Buffer.alloc(128);
    const read = readSync(fd, head, 0, head.length, 0);
    return /^#!\s*\/usr\/bin\/env\s+(?:-S\s+)?node\b/.test(head.toString('utf8', 0, read));
  } catch { return false; }
  finally { if (fd !== undefined) closeSync(fd); }
}

/** Resolve once per pass so update, embed and status use the same executable and interpreter. */
export function toolCommand(file, env = process.env) {
  const PATH = [dirname(file), dirname(process.execPath), env.PATH].filter(Boolean).join(delimiter);
  const bun = needsNode(file) && !Bun.which('node', { PATH });
  return { file: bun ? process.execPath : file, prefix: bun ? [file] : [], env: { ...env, PATH } };
}

export function qmdCommand(env = process.env) {
  const file = findQmd(env);
  if (!file) throw Object.assign(Error('qmd is not installed'), { code: 'ENOENT', problem: 'qmd is not installed' });
  return toolCommand(file, env);
}
