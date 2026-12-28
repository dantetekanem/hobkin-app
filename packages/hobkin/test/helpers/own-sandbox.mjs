import { spawnSync } from 'node:child_process';

// macOS starts no sandbox inside one with other rules, and Hobkin runs a project's own tests inside one.
const { stderr } = spawnSync('/usr/bin/sandbox-exec', ['-p', '(version 1)(allow default)', '/usr/bin/true'], { encoding: 'utf8' });

/** Options for a test that starts a sandbox of its own. Only macOS saying that one is already there skips it. */
export const ownSandbox = {
  skip: /sandbox_apply: Operation not permitted/.test(stderr ?? '') ? 'It needs a sandbox of its own, and one is already around these tests.' : false,
};
