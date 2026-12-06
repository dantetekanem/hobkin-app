import { existsSync, readFileSync, statSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Type } from 'typebox';
import { getAgentDir, parseFrontmatter } from '@earendil-works/pi-coding-agent';

/**
 * The path hobkin loads with `--extension` into every run with tools (`namingExtensions` in `harnesses.mjs`). The main
 * chat's own extension registers the tool itself (`hobkin-extension.mjs`). 070-load-skill.
 */
export const loadSkillExtension = fileURLToPath(import.meta.url);
export const LOAD_SKILL = 'load_skill';

const promptText = name => readFileSync(new URL(`../prompts/${name}.md`, import.meta.url), 'utf8').trim();
const description = promptText('load-skill-tool');
const listLead = promptText('skills-list');

const parameters = Type.Object({
  name: Type.String({ minLength: 1, description: "A skill name or a local Markdown skill file path." }),
}, { additionalProperties: false });

// A skill marked `disable-model-invocation` is one only the user starts, so Pi does not offer it to the model.
const offered = skills => skills.filter(skill => !skill.disableModelInvocation);

/** Listed names keep Pi's precedence. Other skills can be read in place without changing the session's picks. */
function skillFile(name, cwd, listed) {
  if (listed) return listed.filePath;
  if (name.endsWith('.md')) return resolve(cwd, name.startsWith('~/') ? join(homedir(), name.slice(2)) : name);
  if (/^[a-z0-9-]+$/.test(name)) {
    for (const root of [join(getAgentDir(), 'skills'), join(homedir(), '.agents', 'skills')]) {
      const file = join(root, name, 'SKILL.md');
      if (existsSync(file)) return file;
    }
  }
  throw Error(`No installed skill named "${name}" found. Locate its Markdown file and pass its path as name, or read it directly and continue.`);
}

export function createLoadSkillTool(offeredSkills) {
  return {
    name: LOAD_SKILL,
    label: 'Load skill',
    description,
    parameters,
    async execute(_id, { name }, _signal, _update, ctx) {
      const listed = offeredSkills().find(item => item.name === name);
      const file = skillFile(name, ctx.cwd, listed);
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

const XML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' };
const xml = text => text.replace(/[&<>"']/g, char => XML_ESCAPES[char]);

const skillEntry = skill => [
  '  <skill>',
  `    <name>${xml(skill.name)}</name>`,
  `    <description>${xml(skill.description)}</description>`,
  `    <location>${xml(skill.filePath)}</location>`,
  '  </skill>',
];

/** Advertise selected skills without limiting which local skill files an agent can read. */
const skillsSection = skills => [
  listLead,
  '',
  '<available_skills>',
  ...skills.flatMap(skillEntry),
  '</available_skills>',
].join('\n');

/**
 * Registers `load_skill` and returns it. Each turn, as it begins, the tool takes the skills Pi offers it, and Pi's list
 * in the prompt says to load them with the tool. An extension that sets the whole prompt from what it is given sees
 * that list only if it comes later, so the main chat's extension calls this before it adds its own sections.
 */
export default function loadSkill(pi) {
  let offeredSkills = [];
  const tool = createLoadSkillTool(() => offeredSkills);
  pi.registerTool(tool);

  pi.on('before_agent_start', event => {
    offeredSkills = offered(event.systemPromptOptions.skills ?? []);
    if (pi.getActiveTools().includes(LOAD_SKILL)) event.systemPromptOptions.sections.skills = skillsSection(offeredSkills);
  });
  return tool;
}
