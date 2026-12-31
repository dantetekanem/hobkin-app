import { readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { readVersioned } from './file-version.mjs';

const runtime = fileURLToPath(new URL('../..', import.meta.url));
const name = '@earendil-works/pi-coding-agent';
const manifests = new Map();
export const PI_VERSION = JSON.parse(readFileSync(join(runtime, 'package.json'), 'utf8')).peerDependencies[name];
export const PI_MISSING = 'Pi is not installed. Open Hobkin setup to choose an existing Pi or install a private copy.';

// Inspect only the two known project layouts. Bare package resolution can find an ancestor's Pi or ask Bun to download it.
function installation(project, pinned) {
  const dir = join(project, 'node_modules', name);
  try {
    const file = join(dir, 'package.json');
    const manifest = readVersioned(manifests, file, () => JSON.parse(readFileSync(file, 'utf8')), 4);
    if (manifest.name !== name || (pinned && manifest.version !== PI_VERSION)) return null;
    const sdk = join(dir, 'dist/index.js');
    const cli = join(dir, 'dist/bundle/cli.js');
    if (!statSync(sdk).isFile() || !statSync(cli).isFile()) return null;
    return { sdk, cli, version: manifest.version };
  } catch {
    return null;
  }
}

// The host can select (and then install) Pi after startup. An explicit project is authoritative even while empty.
function personalPi() {
  if (process.env.HOBKIN_PI_HOME) return installation(resolve(process.env.HOBKIN_PI_HOME), true);
  const home = process.env.HOBKIN_HOME || join(homedir(), '.hobkin');
  return installation(runtime, false) ?? installation(resolve(home, 'client', 'pi', PI_VERSION), true);
}

export const piSdkEntry = () => personalPi()?.sdk ?? null;
export const piCliPath = () => personalPi()?.cli ?? null;
export const piSdkVersion = () => personalPi()?.version ?? null;

export function piSdkUrl() {
  const entry = piSdkEntry();
  if (!entry) throw Error(PI_MISSING);
  return pathToFileURL(entry).href;
}

export const loadPiSdk = async () => import(piSdkUrl());
