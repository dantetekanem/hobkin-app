import { lstatSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, sep } from 'node:path';

/** Compile one host-selected file into an exact native permission target. No path from a tool is resolved here. */
export function bookkeepingFileTarget(root, configuredFile) {
  if (!isAbsolute(root) || !isAbsolute(configuredFile)) return;
  const parts = relative(root, configuredFile).split(sep);
  if (parts.some(part => part === '' || part === '..') || join(root, ...parts) !== configuredFile) return;
  let home, identity;
  try {
    home = realpathSync(root);
    identity = lstatSync(home);
    if (!identity.isDirectory()) return;
  } catch { return; }
  const directories = [home];
  for (const part of parts.slice(0, -1)) directories.push(join(directories.at(-1), part));
  const file = join(home, ...parts);

  return requested => {
    if (requested !== configuredFile && requested !== file) return false;
    try {
      if (realpathSync(root) !== home) return false;
      const current = lstatSync(home);
      if (current.dev !== identity.dev || current.ino !== identity.ino) return false;
      for (const directory of directories) {
        if (!lstatSync(directory).isDirectory() || realpathSync(directory) !== directory) return false;
      }
      const stat = lstatSync(file, { throwIfNoEntry: false });
      // A first write may create the file, but a native operation must not be pre-approved on any link.
      return !stat || (stat.isFile() && stat.nlink === 1 && realpathSync(file) === file);
    } catch {
      return false;
    }
  };
}
