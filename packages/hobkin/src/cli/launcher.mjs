import { fileURLToPath } from 'node:url';
import { piCliPath, PI_MISSING } from './pi-installation.mjs';

const controls = /[\x00-\x1f\x7f-\x9f]/;
const plain = value => typeof value === 'string' && value.trim() !== '' && !controls.test(value);

// Linker, runtime, shell, git, TLS, path, and Hobkin-internal variables that could inject code or tamper with trust boundaries.
const BLOCKED_ENV_PREFIXES = ['DYLD_', 'LD_', 'HOBKIN_', 'BASH_FUNC_', 'GIT_CONFIG_KEY_', 'GIT_CONFIG_VALUE_'];
const BLOCKED_ENV_NAMES = new Set([
  'PATH', 'HOME', 'TMPDIR', 'USER', 'LOGNAME', 'SHELL', 'ZDOTDIR', 'CDPATH', 'FPATH', 'IFS', 'GLOBIGNORE',
  'BASH_ENV', 'ENV', 'SHELLOPTS', 'BASHOPTS', 'PS4', 'PROMPT_COMMAND',
  'NODE_OPTIONS', 'NODE_TLS_REJECT_UNAUTHORIZED', 'NODE_EXTRA_CA_CERTS', 'NODE_PATH', 'NODE_REPL_EXTERNAL_MODULE', 'NODE_ICU_DATA',
  'BUN_OPTIONS', 'PYTHONPATH', 'PYTHONSTARTUP', 'PYTHONHOME', 'RUBYOPT', 'RUBYLIB', 'PERL5OPT', 'PERL5LIB', 'JAVA_TOOL_OPTIONS', '_JAVA_OPTIONS',
  'SSL_CERT_FILE', 'SSL_CERT_DIR', 'OPENSSL_CONF', 'OPENSSL_ENGINES', 'OPENSSL_MODULES', 'CURL_CA_BUNDLE', 'REQUESTS_CA_BUNDLE',
  'GIT_SSH_COMMAND', 'GIT_SSH', 'GIT_EXTERNAL_DIFF', 'GIT_EXEC_PATH', 'GIT_TEMPLATE_DIR', 'GIT_CONFIG_PARAMETERS',
  'GIT_CONFIG_COUNT', 'GIT_CONFIG_GLOBAL', 'GIT_CONFIG_SYSTEM', 'GIT_ASKPASS', 'SSH_ASKPASS', 'GIT_EDITOR',
  'GIT_SEQUENCE_EDITOR', 'GIT_PAGER', 'GIT_PROXY_COMMAND', 'GIT_SSL_NO_VERIFY', 'GIT_SSL_CAINFO',
  'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'XDG_CACHE_HOME', 'PI_CODING_AGENT_DIR', 'PI_OFFLINE', 'PI_TELEMETRY',
]);
const restrictedEnv = name => BLOCKED_ENV_NAMES.has(name) || BLOCKED_ENV_PREFIXES.some(prefix => name.startsWith(prefix));

// A launcher supplies Pi's credentials itself; Hobkin neither reads nor stores them.
// Matches broad credential substrings plus token/compound patterns for KEY/PAT while avoiding benign words like MONKEY_MODE.
const CREDENTIAL_SUBSTRING = /(?:APIKEY|TOKEN|SECRET|PASS|AUTH|CRED|OAUTH|COOKIE|BEARER|JWT|CERT|PEM)/;
const CREDENTIAL_TOKEN = /(?:^|_)(?:KEYS?|PATS?)\d*(?:_|$)/;
const CREDENTIAL_COMPOUND = /(?:(?:API|ACCESS|AUTH|PRIV|PRIVATE|PUB|PUBLIC|SIGN|SIGNING|SSH|GPG|PGP|TLS|SSL|APP|CLIENT|MASTER|SERVICE|WEBHOOK|SESSION|ENC|ENCRYPT|ENCRYPTION|CRYPTO|LICENSE|AWS|GCP|GITHUB|GITLAB|OPENAI|ANTHROPIC|GEMINI|GOOGLE|AZURE|STRIPE)KEYS?|(?:GITHUB|GITLAB|AZURE|ADO|DEVOPS|ACCESS|PERSONAL)PATS?)\d*(?:_|$)/;
const credential = name => CREDENTIAL_SUBSTRING.test(name) || CREDENTIAL_TOKEN.test(name) || CREDENTIAL_COMPOUND.test(name);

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
    if (!/^[A-Z_][A-Z0-9_]*$/.test(name) || typeof value !== 'string' || controls.test(value) || credential(name)) {
      throw Error(`launcher.env.${name} must be a plain string under an uppercase name that is not a credential`);
    }
    if (restrictedEnv(name)) {
      throw Error(`launcher.env.${name} is a restricted environment variable and is not allowed in launcher.env`);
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
