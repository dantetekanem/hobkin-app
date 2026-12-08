import { execFile } from 'node:child_process';
import { existsSync, lstatSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';
import { isGoal, readProject } from '../work/store.mjs';
import { machineTiers, measureComputer, PHASES, readRun, TIERS } from './run.mjs';
import { resolveDataRoot } from '../migration/admission.mjs';
import { readPublishedPlan, formatPublishedPlan, validPlanRunId } from './plan-view-client.mjs';
import { LUDICROUS_CONTROL_HELP, runLudicrousControl } from './control-commands.mjs';

export const LUDICROUS_INSPECT_HELP = `Ludicrous mode (read only) — inspections
  ludicrous status [--json]       show the selected home's saved run; not live activity
  ludicrous tiers [--json]        measure local agent tiers without optional MCP servers
  ludicrous check PROJECT [--json]  check a registered project's Git working folder without changing it
  ludicrous plan show RUN [--json]  read an already-published plan from the selected live host
\nLudicrous mode (controls)\n${LUDICROUS_CONTROL_HELP}`;

const execute = promisify(execFile);
const slugPattern = /^[a-z0-9][a-z0-9-]{0,59}$/;
const runIdPattern = /^[a-zA-Z0-9][a-zA-Z0-9_-]*$/;
const recordPath = (root, ...parts) => {
  // Keep saved records inside the selected data root. Home aliases are canonicalized before this runs.
  let path = root;
  for (const part of parts) {
    path = join(path, part);
    const entry = lstatSync(path, { throwIfNoEntry: false });
    if (!entry || entry.isSymbolicLink()) return null;
  }
  return lstatSync(path).isFile() ? path : null;
};
const nonnegative = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
const date = value => typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T[\d:.]+Z$/.test(value) && Number.isFinite(Date.parse(value)) ? value : null;

function inspectionRoot(root) {
  // Migration provenance is canonical; resolve symlinked configured homes before admission.
  return resolveDataRoot(realpathSync(root));
}

function status(root) {
  let run = null;
  try {
    root = inspectionRoot(root);
    const pointer = recordPath(root, 'ludicrous', 'current.json');
    const id = pointer && JSON.parse(readFileSync(pointer, 'utf8'))?.run;
    if (typeof id === 'string' && runIdPattern.test(id) && recordPath(root, 'ludicrous', id, 'run.json')) {
      const saved = readRun(root, id);
      if (saved?.id === id && PHASES.includes(saved.phase)) {
        run = {
          id, phase: saved.phase,
          project: typeof saved.slug === 'string' && slugPattern.test(saved.slug) ? saved.slug : null,
          tier: TIERS.includes(saved.tier) ? saved.tier : null,
          planned: typeof saved.planned === 'boolean' ? saved.planned : null,
          approved: typeof saved.approved === 'boolean' ? saved.approved : null,
          startedAt: date(saved.startedAt), stoppedAt: date(saved.stoppedAt), doneAt: date(saved.doneAt),
          spawned: nonnegative(saved.spawned), tokens: nonnegative(saved.tokens), builtMs: nonnegative(saved.builtMs),
        };
      }
    }
  } catch {
    // Bad or absent data isn't evidence of an idle conductor.
  }
  return { source: 'saved-run', liveVerified: false, run };
}

function tiers(root) {
  // An uninitialized home may not yet exist; measure the filesystem it would be on.
  let folder = root;
  while (!existsSync(folder) && dirname(folder) !== folder) folder = dirname(folder);
  const measurements = measureComputer({ folder, mcp: false });
  return { source: 'local-machine', mcpIncluded: false, measurements, ...machineTiers(measurements) };
}

async function check(root, slug) {
  const result = { source: 'registered-project-git', project: slug, clean: false, reason: null };
  const reject = reason => ({ ...result, reason });
  let project;
  try {
    root = inspectionRoot(root);
  } catch {
    return reject('The selected home could not be verified for inspection.');
  }
  try {
    if (slugPattern.test(slug) && recordPath(root, 'work', 'projects.jsonl')) project = readProject(root, slug);
  } catch {
    return reject('The selected home project registry could not be read.');
  }
  if (!project || project.state !== 'chosen') return reject('Not a registered, selected Work project.');
  if (isGoal(project)) return reject('This is a goal, not a code project.');
  if (typeof project.path !== 'string' || !isAbsolute(project.path)) return reject('The project has no local folder.');
  let folder;
  try {
    folder = realpathSync(project.path);
    if (!statSync(folder).isDirectory()) return reject('The project has no local folder.');
  } catch {
    return reject('The project has no local folder.');
  }

  // Never inherit Git's repository/index overrides. Disable optional writes, fsmonitor hooks and
  // untracked-cache updates; Git errors are an unknown state, not a clean tree.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_OPTIONAL_LOCKS: '0', GIT_TERMINAL_PROMPT: '0', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_ATTR_NOSYSTEM: '1', GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '' });
  const git = async (...args) => (await execute('git', ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.untrackedCache=false', '-c', 'core.attributesFile=/dev/null', ...args], { cwd: folder, env, timeout: 15_000, maxBuffer: 4 * 1024 * 1024 })).stdout;
  try {
    const [inside, top] = (await git('rev-parse', '--is-inside-work-tree', '--show-toplevel')).trimEnd().split('\n');
    if (inside !== 'true' || realpathSync(top) !== folder) return reject('The registered folder is not the root of a Git working tree.');
    // A clean/process filter can launch arbitrary programs while Git examines files. Treat a repository
    // configuring one as unverifiable rather than running the filter or claiming an unfiltered match.
    const config = await git('config', '--name-only', '--list');
    if (/^filter\..+\.(?:clean|process)$/mi.test(config)) return reject('Git verification is unavailable for a folder with external clean filters.');
    // Submodules have their own config and can invoke filters independently. Do not recurse into them.
    if (/^160000 /m.test(await git('ls-files', '--stage'))) return reject('Git verification is unavailable for a folder with registered submodules.');
    const changes = await git('status', '--porcelain', '--untracked-files=normal', '--ignore-submodules=all');
    if (changes.length) return reject('This folder has uncommitted changes. Commit them or put them away first.');
    return { ...result, clean: true };
  } catch {
    return reject('Git could not verify a clean working tree in the registered folder.');
  }
}

function format(command, result) {
  if (command === 'status') return result.run
    ? `Ludicrous mode — saved run ${result.run.id}\nProject: ${result.run.project ?? 'unknown'}\nSaved phase: ${result.run.phase}\nTier: ${result.run.tier ?? 'unknown'}\nLive activity not verified.\n`
    : 'Ludicrous mode — no readable saved run. Live activity not verified.\n';
  if (command === 'tiers') return `Ludicrous mode — local machine estimate (optional MCP servers excluded)\nSuggested tier: ${result.picked} agents\n${result.tiers.map(tier => `${tier.agents} agents — ${tier.fits ? 'fits' : 'does not fit'}; ${tier.line}${tier.risk ? ` ${tier.risk}` : ''}`).join('\n')}\n`;
  return `Ludicrous mode — registered project folder check\n${result.clean ? 'Git working tree is clean.' : result.reason}\nFolder check only; planning readiness and live activity not verified.\n`;
}

export async function runLudicrousInspect(root, args) {
  const [command, ...rest] = args;
  if (!command || (['help', '--help', '-h'].includes(command) && rest.length === 0)) return LUDICROUS_INSPECT_HELP;
  if (command === 'plan' && rest[0] === 'show') {
    const [operation, run, ...flags] = rest;
    if (operation !== 'show' || !validPlanRunId(run) || (flags.length && (flags.length !== 1 || flags[0] !== '--json'))) throw Error(LUDICROUS_INSPECT_HELP);
    const result = await readPublishedPlan(root, run);
    return flags.length ? `${JSON.stringify(result, null, 2)}\n` : formatPublishedPlan(result);
  }
  if (['preflight', 'plan', 'answers', 'go', 'resume', 'stop', 'follow'].includes(command)) return await runLudicrousControl(root, args);
  if (!['status', 'tiers', 'check'].includes(command)) throw Error(`Unknown Ludicrous mode inspection command.\n${LUDICROUS_INSPECT_HELP}`);
  const json = rest.includes('--json');
  const operands = rest.filter(arg => arg !== '--json');
  if (rest.length !== operands.length + Number(json) || operands.length !== Number(command === 'check') || operands.some(arg => arg.startsWith('-'))) throw Error(LUDICROUS_INSPECT_HELP);
  const result = command === 'status' ? status(root) : command === 'tiers' ? tiers(root) : await check(root, operands[0]);
  return json ? `${JSON.stringify(result, null, 2)}\n` : format(command, result);
}
