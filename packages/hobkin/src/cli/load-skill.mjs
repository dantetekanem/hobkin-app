import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { longestThatFits, oneLine, shortened } from './skill-descriptions.mjs';

/**
 * The path Hobkin loads with `--extension` into every run with tools (`namingExtensions` in `harnesses.mjs`). The main
 * chat's own extension registers the tool itself (`hobkin-extension.mjs`). 070-load-skill.
 */
export const loadSkillExtension = fileURLToPath(new URL('./load-skill-extension.mjs', import.meta.url));
export const LOAD_SKILL = 'load_skill';

const promptText = name => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8').trim();
const description = promptText('load-skill-tool');
const listLead = promptText('skills-list');
const cutLead = '“…” marks where a description is shortened: `load_skill` with a few words instead of a name finds skills by their whole descriptions.';

const parameters = Type.Object({
  name: Type.String({ minLength: 1, description: 'A skill name, a local Markdown skill file path, or words to find a skill by.' }),
}, { additionalProperties: false });

// A skill marked `disable-model-invocation` is one only the user starts, so Pi does not offer it to the model.
const offered = skills => skills.filter(skill => !skill.disableModelInvocation);

/** The offered skills whose name and whole description hold every word: for a name that is slightly off, or a job. */
function matching(asked, skills) {
  const words = asked.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  if (!words.length || asked.endsWith('.md')) return [];
  return skills.filter(skill => {
    const text = `${skill.name} ${skill.description}`.toLowerCase();
    return words.every(word => text.includes(word));
  });
}

/** Listed names keep Pi's precedence. Other skills can be read in place without changing the session's picks. */
function skillFile(name, cwd, listed, getAgentDir) {
  if (listed) return listed.filePath;
  if (name.endsWith('.md')) return resolve(cwd, name.startsWith('~/') ? join(homedir(), name.slice(2)) : name);
  if (/^[a-z0-9-]+$/.test(name)) {
    for (const root of [join(getAgentDir(), 'skills'), join(homedir(), '.agents', 'skills')]) {
      const file = join(root, name, 'SKILL.md');
      if (existsSync(file)) return file;
    }
  }
  return null;
}

/** Always an error, also when skills match, so a search is never counted as a skill that was loaded (070-load-skill). */
function notFound(name, skills) {
  const found = matching(name, skills);
  if (!found.length) return Error(`No installed skill named "${name}" found. Locate its Markdown file and pass its path as name, or read it directly and continue.`);
  return Error([`No skill is named "${name}". These match. Load one by its name:`, ...found.map(skill => `- ${skill.name}: ${oneLine(skill.description)}`)].join('\n'));
}

export function createLoadSkillTool(offeredSkills, sdk) {
  return {
    name: LOAD_SKILL,
    label: 'Load skill',
    description,
    parameters,
    async execute(_id, { name }, _signal, _update, ctx) {
      const skills = offeredSkills();
      const listed = skills.find(item => item.name === name);
      const { getAgentDir, parseFrontmatter } = sdk;
      const file = skillFile(name, ctx.cwd, listed, getAgentDir);
      if (!file) throw notFound(name, skills);
      if (!statSync(file).isFile()) throw Error(`Expected a Markdown skill file: ${file}`);
      const { frontmatter, body } = parseFrontmatter(readFileSync(file, 'utf8'));
      if (frontmatter['disable-model-invocation'] === true) throw Error(`Only the user can invoke this skill: ${file}`);
      if (!listed && basename(file) !== 'SKILL.md' && !(typeof frontmatter.description === 'string' && frontmatter.description.trim())) {
        throw Error(`Expected a SKILL.md or a standalone Markdown skill with a description: ${file}`);
      }
      const folder = dirname(file);
      const declared = typeof frontmatter.name === 'string' ? frontmatter.name.trim() : '';
      const skillName = listed?.name ?? (declared || basename(folder));
      const text = [`Skill: ${skillName}`, `Folder: ${folder}`, '', body.trim()].join('\n');
      return {
        content: [{ type: 'text', text }],
        details: { name: skillName, folder },
      };
    },
  };
}

// What a request carries, in characters: of one description, what it is and when to use it, and of all of them together.
const LONGEST_LISTED = 180;
const LISTED_CHARS = 14_000;
/** A skill's words never close the prompt section they stand in. */
const inert = text => text.replace(/<(?=\/)/g, '&lt;');

/** Advertise selected skills without limiting which local skill files an agent can read. */
function skillsSection(skills) {
  const listed = skills.map(skill => ({ name: skill.name, about: inert(oneLine(skill.description)) }));
  const lengths = listed.map(({ about }) => about.length);
  const most = Math.min(LONGEST_LISTED, longestThatFits(lengths, LISTED_CHARS));
  return [
    lengths.some(length => length > most) ? `${listLead} ${cutLead}` : listLead,
    '',
    ...listed.map(({ name, about }) => `- ${name}: ${shortened(about, most)}`),
  ].join('\n');
}

/**
 * Registers `load_skill` and returns it. Each turn, as it begins, the tool takes the skills Pi offers it, and Pi's list
 * in the prompt says to load them with the tool. An extension that sets the whole prompt from what it is given sees
 * that list only if it comes later, so the main chat's extension calls this before it adds its own sections.
 */
export default function loadSkill(pi, sdk) {
  let offeredSkills = [];
  const tool = createLoadSkillTool(() => offeredSkills, sdk);
  pi.registerTool(tool);

  pi.on('before_agent_start', event => {
    offeredSkills = offered(event.systemPromptOptions.skills ?? []);
    if (pi.getActiveTools().includes(LOAD_SKILL)) event.systemPromptOptions.sections.skills = skillsSection(offeredSkills);
  });
  return tool;
}
