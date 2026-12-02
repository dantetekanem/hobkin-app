import { readFileSync } from 'node:fs';
import { stripFrontmatter } from '@earendil-works/pi-coding-agent';

// Role prompts load the body directly; registering it for discovery would also offer it to background agents.
export function presidentialBrief() {
  const guidance = readFileSync(new URL('../prompts/human-facing-brief.md', import.meta.url), 'utf8').trim();
  const skill = readFileSync(new URL('../skills/presidential-brief/SKILL.md', import.meta.url), 'utf8');
  return `${guidance}\n\n${stripFrontmatter(skill).trim()}`;
}
