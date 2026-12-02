#!/usr/bin/env bun
// `hobkin worker` as a process of its own (085-compute-pool): what SSH or the local link runs for each request, and the
// detached runner an accepted job starts. It needs nothing of hobkin's home or its app.
import { runWorkerCommand } from './worker-command.mjs';

const args = process.argv.slice(2);
const code = await runWorkerCommand(args, { input: process.stdin, output: process.stdout, errors: process.stderr, env: process.env });
if (args[0] === 'run') {
  // A runner leads the process group its agent ran in, and the job's end is recorded by now: whatever the agent started
  // and left running goes with it.
  try {
    process.kill(-process.pid, 'SIGKILL');
  } catch {
    // It leads no group, as a runner started by hand may not.
  }
}
// Bun cuts what is still on its way down a pipe when a process exits on purpose, and a reply can be large, so the
// process ends by itself, with this code.
process.exitCode = code;
