import { resolve } from 'node:path';
import { addMac, macDelegationId, macTargets, removeMac, setMacDelegation, targetOfMac } from '../native-mac/registry.mjs';
import { runPoolCheck } from './check.mjs';
import { refreshMachines, requestCancel, tickPool } from './coordinator.mjs';
import { readJob, readJobs } from './jobs.mjs';
import { listMachines, pairByAddress, pairMachine, removeMachine, revokeMachine, setLine, setSlots } from './machines.mjs';
import { updateWorker } from './worker-install.mjs';

/**
 * `hobkin pool`, the compute pool on this Mac (085-compute-pool): pair the user's other machines, set their slots, revoke or remove it, and see or cancel the jobs that run there. Every answer is JSON. Tokens are never
 * printed.
 */

const USAGE = `hobkin pool  manage paired workers on this Mac, as JSON
  list                                   paired machines and last-known availability, tools, slots used and free
  mac-add <name> --ssh <user@host>       verify a trusted native Mac (Bun and Antigravity); delegation starts off
  mac-delegate <name> on|off             enable or revoke local chat agents' task briefs to this Mac's workspace folder (~/Projects), without local files
  mac-list | mac-remove <name>           list or forget native Mac targets without changing pooled workers
  pair [name] --ssh <destination> [--slots n]
                                         pair by address alone; the worker at ~/.local/bin/hobkin-worker makes the code over SSH
                                         its host is the name unless given; pairing saves it but does not select it for jobs
  pair <name> --ssh <destination> --code <code> [--slots n] [--remote-command <line>]
                                         complete pairing with a code from a worker already initialized on the SSH destination
  pair <name> --local <worker home> --code <code> [--slots n]
                                         pair a worker home on this Mac, run as this user, to try the pool out
  update <name>                          install this Mac's Hobkin as the machine's worker over SSH, then ask it again
  slots <name> <n>                       concurrent jobs the machine accepts, shared by everyone who sends work
  line <name> <n>                        extra jobs it may hold waiting, 0 to 64; its worker starts each as a slot frees
                                         including while this Mac sleeps; 0 keeps waiting jobs on this Mac
  revoke <name>                          stop new jobs going to it; jobs it has are still followed to their end
  remove <name>                          immediately forget it here and ask its worker to forget this Hobkin; refuses while jobs may run
                                         Settings → External compute previews removal first; Cancel does not remove a machine
  refresh [name]                         ask each machine, or one, who it is and what it has now
  jobs                                   every pool job, oldest first
  job <id>                               one job: where it is, why it waits, its result and its patch file
  cancel <id>                            ask a job to stop; it stays pending until its machine confirms
  tick                                   run one turn of the pool now, as the running Hobkin does every second
  check <machine> --project <slug> --check <name> --revision <commit>
                                         run one of the machine's own named checks on one whole commit, in its isolated
                                         runner, and keep its pass or fail as pool evidence for the commit's tree; exit 0
                                         only when it passed. Its worker sets its checks with hobkin worker check

Choose a paired machine per job with session --machine <name|any>; pairing does not send a job or guarantee live availability.
Open the native tile with hobkin open settings --section compute. The native Remove action shows Confirm removal and Cancel.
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

const CHECK_USAGE = 'Usage: hobkin pool check <machine> --project <slug> --check <name> --revision <commit>';

export async function runPoolCommand(root, args, { output = process.stdout, link, now = Date.now, pollMs, patienceMs, signal } = {}) {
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
    case 'mac-add': {
      if (words.length !== 3 || words[1] !== '--ssh') throw Error('Use mac-add <name> --ssh <user@hostname>.');
      const { probeMac } = await import('../native-mac/ssh.mjs');
      print(await addMac(root, words[0], words[2], probeMac));
      return 0;
    }
    case 'mac-list':
      if (words.length) throw Error('mac-list takes no arguments.');
      print(macTargets(root).map(mac => ({ ...targetOfMac(mac), delegation: Boolean(macDelegationId(root, mac)) })));
      return 0;
    case 'mac-delegate':
      if (words.length !== 2 || !['on', 'off'].includes(words[1])) throw Error('Use mac-delegate <name> on|off.');
      print(setMacDelegation(root, words[0], words[1] === 'on'));
      return 0;
    case 'mac-remove':
      print(removeMac(root, one(words, 'the native Mac name')));
      return 0;
    case 'pair': {
      const { flags, rest } = flagsOf(words, ['--ssh', '--local', '--code', '--slots', '--remote-command']);
      // An SSH address alone: the worker there makes the code.
      if (flags.ssh && !flags.code && !flags.local && !flags['remote-command'] && rest.length <= 1) {
        const slots = flags.slots === undefined ? undefined : Number(flags.slots);
        print(await pairByAddress(root, { destination: flags.ssh, name: rest[0], slots }, { ...linkOption, now: now() }));
        return 0;
      }
      const name = one(rest, 'the machine\'s name, such as hobkin pool pair worker-1 --ssh hobkin@worker-1 --code ABCD-EFGH');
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
    case 'check': {
      const { flags, rest } = flagsOf(words, ['--project', '--check', '--revision']);
      if (rest.length !== 1 || flags.project === undefined || flags.check === undefined || flags.revision === undefined) throw Error(CHECK_USAGE);
      const answer = await runPoolCheck(root, { machine: rest[0], project: flags.project, check: flags.check, revision: flags.revision },
        { ...linkOption, now, ...(pollMs === undefined ? {} : { pollMs }), ...(patienceMs === undefined ? {} : { patienceMs }), ...(signal ? { signal } : {}) });
      print(answer);
      return answer.outcome === 'passed' ? 0 : 1;
    }
    case 'tick': {
      if (words.length) throw Error('hobkin pool tick takes nothing more.');
      const turn = await tickPool({ root, ...linkOption, now: now(), pollMs: 0 });
      print(turn ?? { skipped: 'No pool job yet, or the running Hobkin is ticking the pool right now.' });
      return 0;
    }
    default:
      throw Error(`Unknown pool command: ${command}. hobkin pool help lists them.`);
  }
}
