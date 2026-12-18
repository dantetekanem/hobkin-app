import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { stripFrontmatter } from '@earendil-works/pi-coding-agent';
import { readVersioned } from './file-version.mjs';

const guidanceFile = fileURLToPath(new URL('../prompts/human-facing-brief.md', import.meta.url));
const skillFile = fileURLToPath(new URL('../skills/presidential-brief/SKILL.md', import.meta.url));
const fileCache = new Map();
let cachedPair = null;

// Role prompts load the body directly; registering it for discovery would also offer it to background agents.
export function presidentialBrief() {
  const guidance = readVersioned(fileCache, guidanceFile, () => readFileSync(guidanceFile, 'utf8').trim(), 4);
  const skill = readVersioned(fileCache, skillFile, () => stripFrontmatter(readFileSync(skillFile, 'utf8')).trim(), 4);
  if (cachedPair && cachedPair.guidance === guidance && cachedPair.skill === skill) return cachedPair.value;
  const value = `${guidance}\n\n${skill}`;
  cachedPair = { guidance, skill, value };
  return value;
}
