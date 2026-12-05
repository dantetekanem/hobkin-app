import { lstatSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const shippedSkill = name => fileURLToPath(new URL(`../skills/${name}/SKILL.md`, import.meta.url));

export const TLA_SKILL = shippedSkill('tla-plus');
// copywriting and stop-slop are vendored under MIT, each with its LICENSE beside it.
export const SHIPPED_SKILLS = Object.freeze([
  TLA_SKILL,
  shippedSkill('hegel'),
  shippedSkill('copywriting'),
  shippedSkill('stop-slop'),
  shippedSkill('eli5'),
  shippedSkill('pre-deploy-check'),
]);

/**
 * Each pick is one skill folder (or a link to one), never another catalog to scan. A picks folder that cannot be read
 * leaves the built-ins, so a run never fails over it.
 */
export function hobkinSkills(root) {
  if (!root) return SHIPPED_SKILLS;
  const folder = join(root, 'skills');
  let names;
  try {
    // lstat, so a link in place of the folder is not followed into a whole catalog.
    if (!lstatSync(folder).isDirectory()) return SHIPPED_SKILLS;
    names = readdirSync(folder).sort();
  } catch {
    return SHIPPED_SKILLS;
  }

  const skills = [...SHIPPED_SKILLS];
  for (const name of names) {
    const file = join(folder, name, 'SKILL.md');
    try {
      if (statSync(join(folder, name)).isDirectory() && statSync(file).isFile()) skills.push(file);
    } catch {
      // A broken link or an unreadable pick is skipped.
    }
  }
  return skills;
}

export const skillArguments = (root, extra = []) => [
  '--no-skills', ...[...hobkinSkills(root), ...extra].flatMap(file => ['--skill', file]),
];

// A host started before explicit --skill arguments still names this extension on report runs.
export default function shippedSkills(pi) {
  pi.on('resources_discover', () => ({ skillPaths: [...SHIPPED_SKILLS] }));
}
