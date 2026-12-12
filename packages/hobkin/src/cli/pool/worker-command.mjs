import { CHECK_NAME, CHECK_PROJECT, JOB_ID, MACHINE_NAME, REFUSALS, TOOL, encodeReply, readRequest, refusal, safeRelative } from './protocol.mjs';
import { capabilitiesOf, checksView, commandOk, readyTestImage, initWorker, readConfig, readPairing, setCheck, toolsOf, workerHomeOf } from './worker-home.mjs';
import { answerOp } from './worker-ops.mjs';
import { runJob } from './worker-runner.mjs';

/**
 * `hobkin worker` (085-compute-pool), on the machine that joins the user's compute pool, as an unprivileged user:
 * `init` makes or changes the worker, `show` prints it, `op` answers one request from the coordinator on the Mac, and
 * `run` is the runner an accepted job starts. Its home is its own, `~/.hobkin-worker` unless `--home` or
 * `HOBKIN_WORKER_HOME` names another, and never a hobkin home.
 */

const USAGE = `Usage: hobkin worker <command> [--home folder]
  init [--name name] [--slots n] [--tools a,b | detect] [--agent '["pi","--print"]'] [--model name | ''] [--profiles sdk|off] [--test-image sha256:<image ID>|off] [--new-code | --reset]
       make this machine a worker the Mac can pair with, or change it, and print it as JSON: the first run, --new-code and
       --reset print a one-time pairing code, and --reset forgets the coordinator that holds it
       --profiles sdk enables the bundled, file-tool-only Pi for external chats, children and packets, independently
       of the ordinary --agent command; --test-image runs a short offline self-test in the pinned local image before
       enabling isolated tests for new testing chats. A failed self-test leaves the configuration alone; off disables tests.
       --profiles off disables those roles. A fixed model must match exactly.
  show  print the worker and whether a coordinator holds it, never a secret
  check [<project> <name> --command '["bun","test"]' [--cwd folder] [--seconds n] [--output-kib n] | <project> <name> --off]
       list the named checks this worker runs for the Mac's hobkin pool check, or set or take off one of them. Only a
       name ever comes over the wire: the command is this machine's own, run in the isolated runner --test-image enabled,
       from the folder inside the project, for up to --seconds (120 unless set, at most 1800, 30 minutes) and keeping the
       last --output-kib of what it prints (64 unless set, at most 256 KiB). A worker with no isolated runner runs none.
  op    answer one request from the coordinator, read on stdin, as the Mac sends it over SSH
The home is ~/.hobkin-worker unless --home or HOBKIN_WORKER_HOME names another. Run it as an unprivileged user, never as root.
`;

const VALUE_FLAGS = { init: ['--home', '--name', '--slots', '--tools', '--agent', '--model', '--profiles', '--test-image'], show: ['--home'], op: ['--home'], run: ['--home'],
  check: ['--home', '--command', '--cwd', '--seconds', '--output-kib'] };
const SWITCHES = { init: ['--new-code', '--reset'], check: ['--off'] };

/** A command's flags and the words that are not flags. A flag that takes a value takes the next word, which may be ''. */
function parseFlags(action, words) {
  const flags = {};
  const rest = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (VALUE_FLAGS[action].includes(word)) {
      const value = words[index + 1];
      if (value === undefined || value.startsWith('--')) throw Error(`${word} needs a value.`);
      flags[word.slice(2)] = value;
      index++;
    } else if (SWITCHES[action]?.includes(word)) flags[word.slice(2)] = true;
    else if (word.startsWith('-')) throw Error(`hobkin worker ${action} has no option ${word}.`);
    else rest.push(word);
  }
  return { flags, rest };
}

function agentOf(text) {
  let command;
  try {
    command = JSON.parse(text);
  } catch {
    command = null;
  }
  if (!Array.isArray(command) || !command.length || !command.every(word => typeof word === 'string' && word)) {
    throw Error('--agent takes the agent\'s command as a JSON array of words, such as ["pi","--print","--mode","text","--no-approve"].');
  }
  return command;
}

/** What `init`'s flags change, each checked before anything is touched. */
function changeOf(flags) {
  const change = {};
  if (flags.name !== undefined) {
    if (!MACHINE_NAME.test(flags.name)) throw Error('--name takes a lowercase name of letters, digits and dashes, up to 32 characters, such as build-box.');
    change.name = flags.name;
  }
  if (flags.slots !== undefined) {
    const slots = Number(flags.slots);
    if (!/^[1-9][0-9]*$/.test(flags.slots) || !Number.isSafeInteger(slots)) throw Error('--slots takes a whole number of at least 1.');
    change.slots = slots;
  }
  if (flags.tools !== undefined) {
    const tools = flags.tools === 'detect' ? 'detect' : flags.tools.split(',').map(tool => tool.trim()).filter(Boolean);
    if (tools !== 'detect' && (tools.length > 64 || !tools.every(tool => TOOL.test(tool)))) {
      throw Error('--tools takes tool names separated by commas, such as git,bun, or detect to find the known ones on the PATH.');
    }
    change.tools = tools;
  }
  if (flags.agent !== undefined) change.agent = agentOf(flags.agent);
  if (flags.model !== undefined) {
    if (flags.model.length > 200) throw Error('--model takes a model name of up to 200 characters, or \'\' for the job\'s own.');
    change.model = flags.model;
  }
  if (flags.profiles !== undefined) {
    if (!['sdk', 'off'].includes(flags.profiles)) throw Error('--profiles takes sdk or off.');
    change.profiles = flags.profiles;
  }
  if (flags['test-image'] !== undefined) change.testImage = flags['test-image'];
  if (flags['new-code']) change.newCode = true;
  if (flags.reset) change.reset = true;
  return change;
}

const print = (output, value) => output.write(`${JSON.stringify(value, null, 2)}\n`);

async function init({ flags }, { output, env, verifyTestImage }) {
  const change = changeOf(flags);
  const home = workerHomeOf(flags.home, env);
  const { config, pairingCode, paired } = await initWorker(home, change, { verifyTestImage });
  print(output, { workerId: config.workerId, name: config.name, home, pairingCode, slots: config.slots, tools: toolsOf(config, env), capabilities: capabilitiesOf(config, await readyTestImage(config)), paired });
  return 0;
}

async function show({ flags }, { output, env }) {
  const home = workerHomeOf(flags.home, env);
  const config = readConfig(home);
  if (!config) throw Error(REFUSALS['not-initialized']);
  const pairing = readPairing(home);
  print(output, {
    workerId: config.workerId, name: config.name, home, slots: config.slots, tools: toolsOf(config, env), detectsTools: config.tools === 'detect',
    agent: config.agent, profiles: config.profiles ?? 'default', testImage: config.testImage ?? null, capabilities: capabilitiesOf(config, await readyTestImage(config)), paired: Boolean(pairing.coordinator), open: !pairing.coordinator && Boolean(pairing.code && !pairing.code.usedAt),
    checks: checksView(config),
  });
  return 0;
}

const CHECK_USAGE = 'Usage: hobkin worker check [<project> <name> --command \'["bun","test"]\' [--cwd folder] [--seconds n] [--output-kib n] | <project> <name> --off] [--home folder]';

/** The check `check`'s flags describe, each checked before anything is touched. */
function checkFrom(flags) {
  let command;
  try {
    command = JSON.parse(flags.command);
  } catch {
    command = null;
  }
  if (!commandOk(command)) {
    throw Error('--command takes the check\'s command as a JSON array of words, its program first, such as ["bun","test"]. It never runs through a shell.');
  }
  const check = { command };
  if (flags.cwd !== undefined) {
    if (!safeRelative(flags.cwd)) throw Error('--cwd takes a folder inside the project, such as packages/app, with no .. and no leading /.');
    check.cwd = flags.cwd;
  }
  if (flags.seconds !== undefined) {
    if (!/^[1-9][0-9]{0,3}$/.test(flags.seconds) || Number(flags.seconds) > 1800) throw Error('--seconds takes a whole number from 1 to 1800: a check runs for at most 30 minutes.');
    check.timeoutMs = Number(flags.seconds) * 1000;
  }
  if (flags['output-kib'] !== undefined) {
    if (!/^[1-9][0-9]{0,2}$/.test(flags['output-kib']) || Number(flags['output-kib']) > 256) throw Error('--output-kib takes a whole number from 1 to 256: a check keeps at most 256 KiB of its output.');
    check.outputBytes = Number(flags['output-kib']) * 1024;
  }
  return check;
}

/**
 * `hobkin worker check` (098-check-evidence): the checks this worker runs when the Mac asks for one by name. With no
 * words it lists them; with a project and a name it sets that check from `--command` and its limits, or takes it off with
 * `--off`. Either way it prints whether the isolated runner is set and every check in full.
 */
async function check({ flags, rest }, { output, env }) {
  const home = workerHomeOf(flags.home, env);
  const changing = rest.length > 0 || ['command', 'cwd', 'seconds', 'output-kib', 'off'].some(flag => flags[flag] !== undefined);
  let config;
  if (!changing) {
    config = readConfig(home);
    if (!config) throw Error(REFUSALS['not-initialized']);
  } else {
    const [project, name] = rest;
    if (rest.length !== 2) throw Error(CHECK_USAGE);
    if (!CHECK_PROJECT.test(project)) throw Error(`${project} is no project name: hobkin's short name for it is lowercase letters, digits and dashes, such as api.`);
    if (!CHECK_NAME.test(name)) throw Error(`${name} is no check name: letters, digits, dots, dashes and underscores, up to 64 characters, such as test.`);
    if (flags.off) {
      if (['command', 'cwd', 'seconds', 'output-kib'].some(flag => flags[flag] !== undefined)) throw Error('--off takes the check off and takes no other option.');
      config = await setCheck(home, project, name, null);
    } else {
      if (flags.command === undefined) throw Error(`Give the check's command with --command, such as --command '["bun","test"]', or take it off with --off. ${CHECK_USAGE}`);
      config = await setCheck(home, project, name, checkFrom(flags));
    }
  }
  print(output, { runner: config.testImage ? 'on' : 'off', checks: checksView(config) });
  return 0;
}

async function run({ flags, rest }, { env }) {
  const [jobId] = rest;
  if (rest.length !== 1 || !JOB_ID.test(jobId)) throw Error('Usage: hobkin worker run <job id> [--home folder]');
  await runJob(workerHomeOf(flags.home, env), jobId, { env });
  return 0;
}

/**
 * The reply to the request on `input`. The whole request is read first, whatever the answer, so its sender is never
 * cut off halfway through its source. Every reply from a worker with a home carries its id and name, refusals too, so
 * a coordinator can tell a different machine at the same address; a home with no worker has none to give.
 */
async function replyTo(words, { input, env, uid }) {
  let request;
  try {
    request = await readRequest(input);
  } catch (error) {
    request = { refused: refusal('bad-request', `The request could not be read: ${error.message}`) };
  }
  if (uid === 0) return refusal('root');
  let parsed;
  try {
    parsed = parseFlags('op', words);
    if (parsed.rest.length) throw Error(`hobkin worker op takes no ${parsed.rest[0]}.`);
  } catch (error) {
    return refusal('bad-request', error.message);
  }
  let home;
  let config;
  try {
    home = workerHomeOf(parsed.flags.home, env);
    config = readConfig(home);
  } catch (error) {
    return refusal(home ? 'failed' : 'not-initialized', error.message);
  }
  if (!config) return refusal('not-initialized');
  const worker = { id: config.workerId, name: config.name };
  try {
    return { ...(request.refused ?? await answerOp(request.header, request.source, { home, config, env, uid })), worker };
  } catch (error) {
    return { ...(error.code === 'busy' ? refusal('busy') : refusal('failed', `The worker could not do that: ${error.message}`)), worker };
  }
}

/** `hobkin worker <command>`: the exit code. An `op` always answers, with exit code 0, even when it refuses. */
export async function runWorkerCommand(args, { input = process.stdin, output = process.stdout, errors = process.stderr, env = process.env, uid = process.getuid?.(), verifyTestImage } = {}) {
  const [action, ...words] = args;
  if (action === 'op') {
    output.write(encodeReply(await replyTo(words, { input, env, uid })));
    return 0;
  }
  if (action === undefined || ['help', '--help', '-h'].includes(action)) {
    output.write(USAGE);
    return 0;
  }
  const commands = { init, show, run, check };
  if (!Object.hasOwn(commands, action)) {
    errors.write(`hobkin worker has no command ${action}.\n${USAGE}`);
    return 1;
  }
  if (uid === 0) {
    errors.write(`hobkin worker: ${REFUSALS.root}\n`);
    return 1;
  }
  try {
    return await commands[action](parseFlags(action, words), { output, env, verifyTestImage });
  } catch (error) {
    errors.write(`hobkin worker ${action}: ${error.message}\n`);
    return 1;
  }
}
