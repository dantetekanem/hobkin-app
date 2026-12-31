import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { readVersioned } from './file-version.mjs';

const guidanceFile = fileURLToPath(new URL('../prompts/human-facing-brief.md', import.meta.url));
const skillFile = fileURLToPath(new URL('../skills/presidential-brief/SKILL.md', import.meta.url));
const fileCache = new Map();

/**
 * What every agent that writes to the user is told, in its own directions: the rules that always hold. It is loaded
 * there, never registered as a skill, which would also offer it to background agents. 103-lean-start.
 */
export const presidentialBrief = () => readVersioned(fileCache, guidanceFile, () => readFileSync(guidanceFile, 'utf8').trim(), 4);

/** The whole brief, which `hobkin guide brief` prints: the odds, the shapes and the worked examples. */
export const wholeBrief = () => readVersioned(fileCache, skillFile, () => readFileSync(skillFile, 'utf8').replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, '').trim(), 4);
