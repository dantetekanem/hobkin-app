import { resolve } from 'node:path';
import { refreshMachines, requestCancel, tickPool } from './coordinator.mjs';
import { readJob, readJobs } from './jobs.mjs';
import { listMachines, pairByAddress, pairMachine, removeMachine, revokeMachine, setLine, setSlots } from './machines.mjs';
import { updateWorker } from './worker-install.mjs';

/**
 * `hobkin pool`, the compute pool on this Mac (085-compute-pool): pair the user's other machines, set their slots, revoke or remove it, and see or cancel the jobs that run there. Every answer is JSON. Tokens are never
 * printed.
 */

const USAGE = `hobkin pool  the compute pool on this Mac, as JSON
  list                                   the paired machines: reachable or not, tools, slots used and free
  pair [name] --ssh <destination> [--slots n]
                                         pair the machine at ssh <destination>, whose worker is installed at ~/.local/bin/hobkin-worker:
                                         it makes the pairing code over SSH, and the name is its host unless given
  pair <name> --ssh <destination> --code <code> [--slots n] [--remote-command <line>]
                                         pair a machine that ran hobkin worker init, reached with ssh <destination>
  pair <name> --local <worker home> --code <code> [--slots n]
                                         pair a worker home on this Mac, run as this user, to try the pool out
  slots <name> <n>                       how many jobs the machine runs at once, shared by everyone who sends work
  line <name> <n>                        how many more jobs the machine may hold waiting, 0 to 64; it starts each by itself
                                         when a slot frees, also while this Mac sleeps. 0 keeps waiting jobs on this Mac
  update <name>                          install this Mac's hobkin as the machine's worker over SSH, then ask it again
  revoke <name>                          no new job goes to the machine; jobs it has are still followed to their end
  remove <name>                          forget the machine and ask its worker to forget this hobkin
  refresh [name]                         ask each machine, or one, who it is and what it has now
  jobs                                   every pool job, oldest first
  job <id>                               one job: where it is, why it waits, its result and its patch file
  cancel <id>                            ask a job to stop; it stays pending until its machine confirms
  tick                                   run one turn of the pool now, as the running hobkin does every second
`;

const flagsOf = (words, known) => {
  const flags = {};
  const rest = [];
  for (let index = 0; index < words.length; index++) {
    const word = words[index];
    if (!word.startsWith('--')) rest.push(word);
    else if (known.includes(word) && index + 1 < words.length) flags[word.slice(2)] = words[++index];
    else throw Error(`Unknown or incomplete option: ${word}`);
  }
  return { flags, rest };
};

const one = (words, what) => {
  if (words.length !== 1) throw Error(`It takes ${what}.`);
  return words[0];
};

const summary = ({ id, title, state, machine, pin, reason, createdAt, endedAt, cancel, contact, revision, line }) => ({
  id, title, state, machine: machine ?? null, pin: pin ?? null, ...(line ? { ahead: line.ahead } : {}), ...(reason ? { reason } : {}), createdAt, ...(endedAt ? { endedAt } : {}),
  ...(revision ? { revision } : {}), ...(cancel ? { cancel: cancel.state } : {}), ...(contact?.lost ? { contactLost: contact.since } : {}),
});

export async function runPoolCommand(root, args, { output = process.stdout, link, now = Date.now } = {}) {
  const [command = 'list', ...words] = args;
  const print = value => output.write(`${JSON.stringify(value, null, 2)}\n`);
  const linkOption = link ? { link } : {};
  switch (command) {
    case 'help':
    case '--help':
      output.write(USAGE);
      return 0;
    case 'list':
      print(listMachines(root));
      return 0;
    case 'pair': {
      const { flags, rest } = flagsOf(words, ['--ssh', '--local', '--code', '--slots', '--remote-command']);
      // An SSH address alone: the worker there makes the code.
      if (flags.ssh && !flags.code && !flags.local && !flags['remote-command'] && rest.length <= 1) {
        const slots = flags.slots === undefined ? undefined : Number(flags.slots);
        print(await pairByAddress(root, { destination: flags.ssh, name: rest[0], slots }, { ...linkOption, now: now() }));
        return 0;
      }
      const name = one(rest, 'the machine\'s name, such as hobkin pool pair proxmox-1 --ssh hobkin@proxmox-1 --code ABCD-EFGH');
      if (Boolean(flags.ssh) === Boolean(flags.local)) throw Error('Name how to reach it: --ssh <destination>, or --local <worker home> for a worker on this Mac.');
      if (flags.local && flags['remote-command']) throw Error('--remote-command goes with --ssh.');
      const spec = flags.ssh ? { kind: 'ssh', destination: flags.ssh, ...(flags['remote-command'] ? { remoteCommand: flags['remote-command'] } : {}) }
        : { kind: 'local', home: resolve(flags.local) };
      const slots = flags.slots === undefined ? undefined : Number(flags.slots);
      print(await pairMachine(root, { name, link: spec, code: flags.code, slots }, { ...linkOption, now: now() }));
      return 0;
    }
    case 'update': {
      if (words.length !== 1) throw Error('hobkin pool update takes a machine\'s name.');
      print(await updateWorker(root, words[0]));
      return 0;
    }
    case 'slots': {
      if (words.length !== 2) throw Error('hobkin pool slots takes a machine\'s name and a number.');
      print(setSlots(root, words[0], Number(words[1])));
      return 0;
    }
    case 'line': {
      if (words.length !== 2 || !/^\d{1,2}$/.test(words[1])) throw Error('hobkin pool line takes a machine\'s name and a number from 0 to 64.');
      print(setLine(root, words[0], Number(words[1])));
      return 0;
    }
    case 'revoke':
      print(revokeMachine(root, one(words, 'a machine\'s name'), now()));
      return 0;
    case 'remove':
      print(await removeMachine(root, one(words, 'a machine\'s name'), linkOption));
      return 0;
    case 'refresh':
      if (words.length > 1) throw Error('hobkin pool refresh takes one machine\'s name, or none for every machine.');
      print(await refreshMachines(root, { ...linkOption, now: now(), ...(words.length ? { names: words } : {}) }));
      return 0;
    case 'jobs':
      if (words.length) throw Error('hobkin pool jobs takes nothing more.');
      print(readJobs(root).map(summary));
      return 0;
    case 'job': {
      const id = one(words, 'a job\'s id');
      const job = readJob(root, id);
      if (!job) throw Error(`No pool job ${id}. hobkin pool jobs lists them.`);
      print(job);
      return 0;
    }
    case 'cancel':
      print(requestCancel(root, one(words, 'a job\'s id'), { now: now() }));
      return 0;
    case 'tick': {
      if (words.length) throw Error('hobkin pool tick takes nothing more.');
      const turn = await tickPool({ root, ...linkOption, now: now(), pollMs: 0 });
      print(turn ?? { skipped: 'No pool job yet, or the running hobkin is ticking the pool right now.' });
      return 0;
    }
    default:
      throw Error(`Unknown pool command: ${command}. hobkin pool help lists them.`);
  }
}
