/*
 * The tools each kind of agent does without when hobkin starts Pi through a configured launcher. A launcher loads its own
 * extensions (`launcher.mjs`), so hobkin cannot name the ones a run needs as it does without one (`namingExtensions` in
 * `harnesses.mjs`), and every agent would be offered every tool they bring. The user lists them for each kind in
 * config.json, by name or as `*` patterns, under `launcherExcludeTools`, such as
 * `{ "main": ["delegate_task", "queue_*"], "routine": ["delegate_task"] }`. A kind with no list keeps every tool. Pi leaves
 * them out with its own `--exclude-tools`, after every other choice of tools (Pi's `docs/cli.md`).
 */

export const LAUNCHER_KINDS = Object.freeze(['main', 'routine', 'durable', 'session', 'work']);
const MOST_EXCLUDED = 100;
// A tool's name or a pattern with `*`, as Pi takes them. Pi splits its list on commas, so a name holds none.
const toolName = /^[A-Za-z0-9_.:*-]{1,128}$/;
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);

/** Throws in plain words unless `value` is absent or lists, for kinds of agent only, at most 100 tool names or patterns each. */
export function validateLauncherExcludeTools(value) {
  if (value === undefined) return;
  if (!record(value) || Object.keys(value).some(kind => !LAUNCHER_KINDS.includes(kind))) {
    throw Error(`launcherExcludeTools lists tools only for ${LAUNCHER_KINDS.join(', ')}`);
  }
  for (const [kind, tools] of Object.entries(value)) {
    if (!Array.isArray(tools) || tools.length > MOST_EXCLUDED || !tools.every(tool => typeof tool === 'string' && toolName.test(tool))) {
      throw Error(`launcherExcludeTools.${kind} must list at most ${MOST_EXCLUDED} tool names or * patterns, without commas or spaces`);
    }
  }
}

/** Pi's flags that leave out the tools the user listed for this kind of agent, or none. Only a run through a launcher is given them. */
export function launcherFilterArgs(kind, excludeTools) {
  if (!LAUNCHER_KINDS.includes(kind)) throw Error(`Unknown kind of agent for a launcher: ${kind}.`);
  validateLauncherExcludeTools(excludeTools);
  const tools = [...new Set(excludeTools?.[kind] ?? [])];
  return tools.length ? ['--exclude-tools', tools.join(',')] : [];
}
