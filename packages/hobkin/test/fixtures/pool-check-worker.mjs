// The local link runs this fixture as the worker process of the `hobkin pool check` tests (098-check-evidence). The
// worker's store, its own list of checks, its checkout, its detached runner and the isolated runner's own code are the
// production ones. Only Podman is a stand-in, `pool-check-engine.mjs`, whose log is the folder `engine` beside the
// worker's home.
//
// With POOL_CHECK_RUNNER=machine the detached runner uses this machine's own engine instead, as a worker whose isolated
// runner went away between taking a check and running it.
import { spawn } from 'node:child_process';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as runner from '../../src/cli/pool/project-runner.mjs';
import { encodeReply, readRequest, refusal } from '../../src/cli/pool/protocol.mjs';
import { readConfig } from '../../src/cli/pool/worker-home.mjs';
import { answerOp } from '../../src/cli/pool/worker-ops.mjs';
import { runJob } from '../../src/cli/pool/worker-runner.mjs';

const ENGINE = fileURLToPath(new URL('./pool-check-engine.mjs', import.meta.url));
const [action, id] = process.argv.slice(2), home = process.argv.at(-1);
const config = readConfig(home);
const engine = () => ({ file: process.execPath, prefix: [ENGINE, join(home, '..', 'engine'), config.testImage], env: {} });

if (action === 'op') {
  const { header, source, refused } = await readRequest(process.stdin);
  let reply;
  try {
    reply = refused ?? await answerOp(header, source, { home, config, uid: 1000,
      checkImage: (image, proof) => runner.testImageReady(image, proof, { engine }),
      launchRunner(_, jobId) {
        const started = spawn(process.execPath, [import.meta.filename, 'run', jobId, '--home', home], { detached: true, stdio: 'ignore' });
        started.unref();
        return started.pid;
      } });
  } catch (error) {
    reply = refusal(error.code === 'busy' ? 'busy' : 'failed', `The worker could not do that: ${error.message}`);
  }
  process.stdout.write(encodeReply({ ...reply, worker: { id: config.workerId, name: config.name } }));
} else if (action === 'run') {
  if (process.env.POOL_CHECK_RUNNER === 'machine') await runJob(home, id, {});
  else await runJob(home, id, { runCheck: (request, limits) => runner.runProjectCheck(request, limits, { engine }) });
}
