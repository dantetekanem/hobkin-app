import { fileURLToPath } from 'node:url';
import { piCliPath, PI_MISSING } from './pi-installation.mjs';

const controls = /[\x00-\x1f\x7f-\x9f]/;
const plain = value => typeof value === 'string' && value.trim() !== '' && !controls.test(value);
// A launcher supplies Pi's credentials itself; Hobkin neither reads nor stores them.
const credentialWords = new Set(['KEY', 'APIKEY', 'TOKEN', 'SECRET', 'PASSWORD', 'PASSWD', 'CREDENTIAL', 'CREDENTIALS', 'AUTH', 'BEARER']);
const credential = name => name.split('_').some(word => credentialWords.has(word));

export function validateLauncher(launcher) {
  if (launcher === undefined) return;
  const { command, env = {}, managedExtensions = false } = launcher ?? {};
  if (!launcher || typeof launcher !== 'object' || Array.isArray(launcher)
    || Object.keys(launcher).some(key => !['command', 'env', 'managedExtensions'].includes(key))) {
    throw Error('launcher accepts only command, env and managedExtensions');
  }
  if (!Array.isArray(command) || command.length < 1 || command.length > 8 || !command.every(plain) || command[0].startsWith('-')) {
    throw Error('launcher.command must list 1–8 plain strings, the first not starting with -');
  }
  if (!env || typeof env !== 'object' || Array.isArray(env) || Object.keys(env).length > 20) {
    throw Error('launcher.env must be an object of at most 20 entries');
  }
  for (const [name, value] of Object.entries(env)) {
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || credential(name) || typeof value !== 'string' || controls.test(value)) {
      throw Error(`launcher.env.${name} must be a plain string under an uppercase name that is not a credential`);
    }
  }
  if (typeof managedExtensions !== 'boolean') throw Error('launcher.managedExtensions must be true or false');
}

const SIZE = /^(\d+(?:\.\d+)?)([KkMm])?$/;

function sizeOf(text) {
  const found = SIZE.exec(text ?? '');
  if (!found) return null;
  const unit = found[2]?.toUpperCase();
  return Math.round(Number(found[1]) * (unit === 'M' ? 1_000_000 : unit === 'K' ? 1000 : 1));
}

/** Desktop discovery and the CLI check must agree, even when a wrapper prints a banner or Pi prints login instructions. */
export function parseLauncherModels(text = '') {
  const lines = text.replace(/\x1b\[[0-9;]*m/g, '').split('\n');
  const header = lines.findIndex(line => /^\s*provider\s+model(?:\s|$)/.test(line));
  if (header < 0) return [];
  const names = lines[header].trim().split(/\s+/);
  const thinking = names.indexOf('thinking');
  const context = names.indexOf('context');
  const models = [];
  for (const line of lines.slice(header + 1)) {
    if (!line.trim() && models.length) break;
    const columns = line.trim().split(/\s+/);
    const [provider, id] = columns;
    if (!provider || !id || columns.length < names.length) continue;
    if (thinking > 1 && !/^(yes|no)$/i.test(columns[thinking] ?? '')) continue;
    models.push({
      provider, id,
      thinks: thinking > 1 && columns[thinking].toLowerCase() === 'yes',
      contextWindow: context > 1 ? sizeOf(columns[context]) : null,
    });
  }
  return models;
}

const activityCli = fileURLToPath(new URL('./pi-activity.mjs', import.meta.url));

export function piCommand(launcher, args, { activity = false } = {}) {
  validateLauncher(launcher);
  if (launcher) return { command: launcher.command[0], args: [...launcher.command.slice(1), ...args] };
  const cli = piCliPath();
  if (!cli) throw Error(PI_MISSING);
  return { command: process.execPath, args: [activity ? activityCli : cli, ...args] };
}

// A launcher owns Pi's environment, so Hobkin adds only launcher.env and leaves network and telemetry defaults to it.
export const piEnvironment = launcher => launcher
  ? { ...process.env, ...launcher.env }
  : { ...process.env, PI_OFFLINE: '1', PI_TELEMETRY: '0' };
