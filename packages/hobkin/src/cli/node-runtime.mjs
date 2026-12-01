import { delimiter, dirname } from 'node:path';
import manifest from '../../package.json' with { type: 'json' };

const required = manifest.engines.node;
if (process.versions.node !== required) {
  throw Error(`hobkin requires Node ${required}; this process is running ${process.version}. Put Node ${required} first on PATH and check node -v before restarting hobkin.`);
}

// The CLI and host may be launched by absolute path with an older `node` first on PATH.
// Give env-node scripts and workers the same runtime as their parent, including after a login-shell PATH refresh.
const bin = dirname(process.execPath);
process.env.PATH = [bin, ...(process.env.PATH ?? '').split(delimiter).filter(dir => dir && dir !== bin)].join(delimiter);
