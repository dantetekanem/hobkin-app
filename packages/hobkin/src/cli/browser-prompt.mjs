import { readFileSync } from 'node:fs';

/**
 * Browser prompt guidance keyed by prompt kind (`main`, `background`, `durable`, `session-job`).
 * Prompt files on disk carry the opt-out default (Chrome / each agent's own default tooling);
 * when the user opts into Hobkin's native Canvas browser in Settings, this swaps in the native
 * Hobkin Browser instructions.
 */
function loadSections() {
  const text = readFileSync(new URL('../prompts/browser-directions.md', import.meta.url), 'utf8');
  const [, ...parts] = text.split(/^<!-- (.+) -->\n/m);
  const sections = new Map();
  for (let i = 0; i < parts.length; i += 2) {
    sections.set(parts[i], parts[i + 1].trim());
  }
  return sections;
}

function requireSection(sections, kind, mode) {
  const section = sections.get(`${kind}:${mode}`);
  if (!section) throw Error(`Missing browser prompt section: ${kind}:${mode}`);
  return section;
}

export function browserSection(kind, mode) {
  return requireSection(loadSections(), kind, mode);
}

export function applyBrowserPrompt(text, kind, nativeBrowser = false) {
  if (!nativeBrowser) return text;
  // Templates are read live; read both sections from one current file snapshot too.
  const sections = loadSections();
  const fallback = requireSection(sections, kind, 'default');
  const native = requireSection(sections, kind, 'native');
  if (!text.includes(fallback)) throw Error(`Prompt for ${kind} does not contain its default browser section.`);
  return text.replace(fallback, native);
}
