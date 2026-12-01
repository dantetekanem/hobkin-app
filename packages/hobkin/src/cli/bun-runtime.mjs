import { delimiter, dirname } from 'node:path';
import manifest from '../../package.json' with { type: 'json' };

const required = manifest.engines.bun;
if (process.versions.bun !== required) {
  throw Error(`hobkin requires Bun ${required}; running ${process.versions.bun ? 'Bun ' + process.versions.bun : process.release.name}. Check bun --version before restarting hobkin.`);
}

// Workers launched by name must inherit the host's Bun ahead of any older install.
const bin = dirname(process.execPath);
process.env.PATH = [bin, ...(process.env.PATH ?? '').split(delimiter).filter(dir => dir && dir !== bin)].join(delimiter);
