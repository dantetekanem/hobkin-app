/**
 * The commands for how Work builds and checks (097-build-pulse, 098-check-evidence): `work build` and `work checks`
 * choose, `work evidence` reads what is known of a commit's checks, and `work pulse` compares the two ways of building.
 */
import { BUILD_ARMS, CHECK_MODES, buildSetting, checksMode, setBuild, setChecks } from './build-settings.mjs';
import { reply } from './controls.mjs';
import { evidenceView } from './evidence.mjs';
import { findProject } from './names.mjs';
import { paths } from './store.mjs';
import { ghWithin } from './unmerged.mjs';

const HOST_TIMEOUT_MS = 20000;

/** `[value] [--project slug]`, in either order. */
function chosenFrom(args, usage) {
  const words = [...args];
  const at = words.indexOf('--project');
  const reference = at < 0 ? null : words.splice(at, 2)[1];
  if (at >= 0 && !reference) throw Error(usage);
  if (words.length > 1) throw Error(usage);
  return { value: words[0] ?? null, reference };
}

const BUILD_SAYS = {
  classic: 'the directions every run read before, and no line from hobkin while it works',
  pulse: 'the short page, with a line from hobkin when something is missing at the moment it matters',
  split: 'each item in one of the two by its id, so they can be compared',
};
const CHECKS_SAYS = {
  again: 'every reader runs its own checks, as before',
  once: 'a check that passed in a clean checkout for the same content is read and not run again',
  hosted: 'as once, and the review runs no test in its own checkout: what the code host did not answer stays unknown',
};

function choice(root, args, { name, allowed, says, read, write }) {
  const usage = `Usage: hobkin work ${name} [${allowed.join(' | ')}] [--project slug]. Say one of: ${allowed.join(', ')}.`;
  const { value, reference } = chosenFrom(args, usage);
  const project = reference ? findProject(root, reference) : null;
  if (value !== null && !allowed.includes(value)) throw Error(usage);
  if (value !== null) write(root, value, { slug: project?.slug ?? null });
  const now = read(root, project?.slug ?? null);
  const where = project ? project.slug : 'Work';
  return reply(`${where} ${value === null ? 'is on' : 'is now on'} ${now}: ${says[now]}.`, { [name]: now, ...(project ? { project: project.slug } : {}) });
}

export const buildCommand = (root, args) => choice(root, args, { name: 'build', allowed: BUILD_ARMS, says: BUILD_SAYS, read: buildSetting, write: setBuild });

export const checksCommand = (root, args) => choice(root, args, { name: 'checks', allowed: CHECK_MODES, says: CHECKS_SAYS, read: checksMode, write: setChecks });

/** `work evidence <project> <commit>`: what is known of that commit's checks, after reading the code host's. */
export async function evidenceCommand(root, [reference, revision = 'HEAD'], { gh = ghWithin(HOST_TIMEOUT_MS) } = {}) {
  const project = findProject(root, reference);
  const repo = project.path ?? paths(root, project.slug).clone;
  return evidenceView(root, { slug: project.slug, repo, revision, gh });
}
