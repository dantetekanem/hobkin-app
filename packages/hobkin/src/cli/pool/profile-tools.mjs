import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { Type } from 'typebox';
import { safeRelative } from './profile-wire.mjs';

const MAX_FILE = 1024 * 1024;
const pathSchema = Type.String({ description: 'A path relative to the working directory; use . for the directory itself.' });
const result = text => ({ content: [{ type: 'text', text }], details: {} });

/** These tools can create regular files and directories, never links. No process is allowed to run repository code here. */
export function workspacePath(workspace, cwd, path) {
  if (!safeRelative(path)) throw Error('Use a path in the worker workspace.');
  const root = realpathSync(workspace), file = resolve(realpathSync(cwd), path), inside = relative(root, file);
  if (inside === '') return root;
  if (!safeRelative(inside)) throw Error('Use a path in the worker workspace.');
  const metadata = lstatSync(join(root, '.git'), { throwIfNoEntry: false });
  let parent = root;
  for (const part of inside.split('/')) {
    parent = join(parent, part);
    const info = lstatSync(parent, { throwIfNoEntry: false });
    if (!info) continue;
    if ((!info.isDirectory() && (!info.isFile() || info.nlink !== 1)) || (metadata && info.dev === metadata.dev && info.ino === metadata.ino)) {
      throw Error('Links, special files and Git metadata are not accessible to a worker profile.');
    }
  }
  return file;
}

/** Deliberately no subprocess, network, extension, arbitrary-path, or helper tool. Names do not shadow SDK built-ins. */
export function workspaceTools(workspace, cwd, writable = null) {
  const tool = (name, description, parameters, run) => ({ name, label: name, description, parameters,
    execute: async (_, args) => result(run(workspacePath(workspace, cwd, args.path), args)) });
  return [
    tool('workspace_list', 'List entries in a workspace directory (up to 1000).', Type.Object({ path: pathSchema }), file =>
      readdirSync(file, { withFileTypes: true }).filter(entry => entry.name.toLowerCase() !== '.git').slice(0, 1000)
        .map(entry => entry.name + (entry.isDirectory() ? '/' : '')).join('\n')),
    tool('workspace_read', 'Read a workspace text file (up to 1 MiB).', Type.Object({ path: pathSchema }), file => {
      const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        const stat = fstatSync(fd);
        if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_FILE) throw Error('Choose a regular text file up to 1 MiB.');
        return readFileSync(fd, 'utf8');
      } finally { closeSync(fd); }
    }),
    tool('workspace_write', 'Write a complete workspace text file (up to 1 MiB); create its directories if needed.',
      Type.Object({ path: pathSchema, content: Type.String() }), (file, { content }) => {
        if (writable) {
          const path = relative(realpathSync(workspace), file);
          if (!writable.some(owned => path === owned || path.startsWith(`${owned}/`))) throw Error('Write only within this packet’s owned paths or its trail.');
          // A case-insensitive filesystem may accept a spelling that actually names an unowned path.
          let parent = realpathSync(workspace);
          for (const part of path.split('/')) {
            const next = join(parent, part);
            if (!lstatSync(next, { throwIfNoEntry: false })) break;
            if (!readdirSync(parent).includes(part)) throw Error('Write the exact spelling of this packet’s owned paths.');
            parent = next;
          }
        }
        if (Buffer.byteLength(content) > MAX_FILE) throw Error('A worker can write up to 1 MiB at a time.');
        mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
        const fd = openSync(file, constants.O_WRONLY | constants.O_NOFOLLOW | constants.O_CREAT | constants.O_TRUNC | constants.O_NONBLOCK, 0o600);
        try { writeFileSync(fd, content); } finally { closeSync(fd); }
        return 'Written.';
      }),
  ];
}
