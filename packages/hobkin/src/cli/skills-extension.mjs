import { fileURLToPath } from 'node:url';

/**
 * The Pi skills hobkin ships in `src/skills`, each by its SKILL.md. The main chat names them to its resource loader
 * (`pi-extensions.mjs`), or with `--skill` under a launcher (`rpc-session.mjs`). Report-writing runs get them from this file, a Pi
 * extension that adds them through Pi's own `resources_discover` event.
 */
const shippedSkill = name => fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url));

export const TLA_SKILL = shippedSkill('tla-plus');
// copywriting and stop-slop are vendored under MIT, each with its LICENSE beside it.
export const SHIPPED_SKILLS = Object.freeze([
  TLA_SKILL,
  shippedSkill('copywriting'),
  shippedSkill('stop-slop'),
  shippedSkill('eli5'),
  shippedSkill('pre-deploy-check'),
]);

export const skillsExtension = fileURLToPath(import.meta.url);

const WORK_PURPOSES = ['work-discover', 'work-look', 'work-do'];

/** Adds this extension to report-writing runs. A launcher picks its own, so a run with no list is left alone. */
export function withShippedSkills(run) {
  return (request, options) => {
    const writesReport = request.purpose === undefined || WORK_PURPOSES.includes(request.purpose);
    if (!writesReport || !request.extensions) return run(request, options);

    return run({ ...request, extensions: [...request.extensions, skillsExtension] }, options);
  };
}

export default function shippedSkills(pi) {
  pi.on('resources_discover', () => ({ skillPaths: [...SHIPPED_SKILLS] }));
}
