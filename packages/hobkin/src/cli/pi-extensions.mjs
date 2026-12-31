import { isAbsolute, sep } from 'node:path';
import { lstatSync, readFileSync } from 'node:fs';
import { loadPiSdk } from './pi-installation.mjs';
import { resolveResourcePolicy } from './resource-policy.mjs';
import { fileURLToPath } from 'node:url';
import { ownedRoleTools } from './owned-agent-extension.mjs';
import { folderChangesExtension } from './folder-changes-extension.mjs';
import { hobkinSkills } from './skills-extension.mjs';

// Naming extensions turns off the ones Pi adds by itself, so its built-in ones are named too.
const PI_BUILT_INS = ['llama.cpp', 'codemode', 'tool-search', 'mcp'];
// Hobkin has its own face and runs Antigravity natively through `agy acp`. These stay out of the chat and background runs.
const LEFT_OUT = ['pi-emote', 'pi-antigravity'];
/**
 * The main chat compacts by Hobkin's rule and keeps Hobkin's memory. One package holds compaction off until the window is nearly full, which let
 * the chat reach 420K tokens and lose its own past, and one adds a second memory beside Hobkin's. The scheduler gave the main agent timers of its
 * own beside Hobkin's routines, and posted what they found as if the user had typed it. Durable chats also need Pi's native threshold and
 * overflow recovery: preserve mode cancels both, including on reopening a full conversation. Other jobs keep their own compaction policy.
 */
export const LEFT_OUT_OF_DURABLE_CHAT = ['pi-cache-compact-preserved-messages'];
export const LEFT_OUT_OF_THE_MAIN_CHAT = [...LEFT_OUT_OF_DURABLE_CHAT, 'pi-memory', 'pi-scheduler'];
/**
 * Hobkin gives every run its own of these: `tool_search`, which also loads the tools that wait (`tool-loading-extension.mjs`,
 * 103-lean-start), and the two extensions a user may have named in Pi's settings so their own Pi starts lean too.
 */
export const LEFT_OUT_FOR_HOBKINS_OWN = Object.freeze(['builtin:tool-search', 'load-skill-extension.mjs', 'tool-loading-extension.mjs']);
/** A run that reads Hobkin's memories has one memory, Hobkin's: the Pi memory package stays out of it (057-shared-memory). */
export const LEFT_OUT_WITH_MEMORIES = Object.freeze(['pi-memory']);

const keptWithout = names => ({ enabled, path }) => enabled && !path.split(sep).some(part => names.includes(part));
// The main chat's Pi records the outward calls its agent makes (`outward-guard-extension.mjs`, 075-chief-of-staff S17).
const outwardGuardExtension = fileURLToPath(new URL('./outward-guard-extension.mjs', import.meta.url));

/** What Pi would load in this folder, without the extensions Hobkin leaves out. Nothing is loaded or installed to find out. */
export async function extensionPaths(cwd, { agentDir, builtIns = PI_BUILT_INS, leaveOut = [] } = {}) {
  const { DefaultPackageManager, SettingsManager, getAgentDir } = await loadPiSdk();
  const directory = agentDir ?? getAgentDir();
  const settingsManager = SettingsManager.create(cwd, directory);
  const manager = new DefaultPackageManager({ cwd, agentDir: directory, settingsManager, builtinExtensions: builtIns });
  const { extensions } = await manager.resolve(async () => 'skip');
  return extensions.filter(keptWithout([...LEFT_OUT, ...leaveOut])).map(({ path }) => path);
}

export const AUTORESEARCH_MISSING = 'Pi does not load pi-autoresearch in this folder, so Autoresearch cannot run. Install it from Settings › Check this Mac, or turn it on in Extensions.';

export async function autoresearchMissing(cwd, paths = extensionPaths) {
  try {
    return (await paths(cwd)).some(path => path.split(sep).includes('pi-autoresearch')) ? null : AUTORESEARCH_MISSING;
  } catch (error) {
    return `Hobkin could not read which extensions Pi loads here: ${error instanceof Error ? error.message : String(error)}`;
  }
}

/** Trusted inventory metadata only; selections without a provider are unavailable, never discovered implicitly. */
export function mainSdkResources(selection, candidates = [], root) {
  const policy = resolveResourcePolicy(selection, 'main', candidates);
  if (policy.selected.mcp.length || policy.selected.tools.length) throw Error('Selected MCP/tool binding is unavailable in the main SDK.');
  const paths = kind => policy.selected[kind].map(id => {
    const path = candidates.find(candidate => candidate.id === id)?.path;
    if (typeof path !== 'string' || !isAbsolute(path) || !lstatSync(path).isFile()) {
      throw Error('Selected resource requires an installed absolute regular-file path.');
    }
    return path;
  });
  const builtinPaths = ['builtin:codemode', 'builtin:tool-search'];
  const instructions = paths('instructions').map(path => ({ path, content: readFileSync(path, 'utf8') }));
  const skills = paths('skills'), templates = paths('templates'), extensions = paths('extensions');
  // Hobkin's own skills load whatever is chosen. Only the chosen ones must load for the chat to start.
  const loadedSkills = [...hobkinSkills(root), ...skills];
  const selectedOnly = (items, allowed, key) => {
    if (items.some(item => !allowed.includes(item[key]))) throw Error('Unexpected inherited resource re-enabled.');
    return items;
  };
  return {
    builtinTools: policy.builtinTools,
    assertLoaded(loader) {
      const loaded = loader.getExtensions();
      const skillResult = loader.getSkills(), promptResult = loader.getPrompts();
      if (loaded.errors.length || [...skillResult.diagnostics, ...promptResult.diagnostics].some(item => item.type === 'error')) {
        throw Error('Selected SDK resources failed to load; inspect resourceLoader diagnostics.');
      }
      for (const [expected, actual, key] of [
        [[...builtinPaths, ...extensions], loaded.extensions, 'path'], [skills, skillResult.skills, 'filePath'], [templates, promptResult.prompts, 'filePath'],
      ]) {
        if (expected.some(path => !actual.some(item => item[key] === path))) throw Error('Selected SDK resource is unavailable after loading.');
      }
    },
    loader: {
      noExtensions: true, noSkills: true, noPromptTemplates: true, noContextFiles: true, noThemes: true,
      additionalExtensionPaths: [...builtinPaths, ...extensions, outwardGuardExtension, folderChangesExtension],
      additionalSkillPaths: loadedSkills, additionalPromptTemplatePaths: templates,
      agentsFilesOverride: () => ({ agentsFiles: instructions }),
      systemPrompt: '', systemPromptOverride: () => undefined,
      skillsOverride: base => ({ ...base, skills: selectedOnly(base.skills, loadedSkills, 'filePath') }),
      promptsOverride: base => ({ ...base, prompts: selectedOnly(base.prompts, templates, 'filePath') }),
      themesOverride: base => ({ ...base, themes: [] }),
    },
  };
}

/** Owned children never discover extensions; managed wrappers cannot promise this contract yet. */
export function ownedExtensionArguments(role, launcher) {
  if (role === 'theme' && launcher !== undefined) {
    throw Error('Theme requires installed Pi without a configured launcher');
  }
  if (launcher?.managedExtensions) throw Error('Managed launcher cannot isolate owned children');
  return [
    ...(role === 'theme'
      ? ['--no-builtin-tools', '--no-context-files']
      : []),
    ...extensionArguments([
      fileURLToPath(new URL('./owned-agent-extension.mjs', import.meta.url)),
      ...(role === 'theme' ? [] : [folderChangesExtension]),
    ]),
    '--no-mcp', '--no-skills', '--no-prompt-templates', '--no-themes',
    '--tools', ownedRoleTools(role).join(','), '--exclude-tools', 'mcp__*',
  ];
}

// Pi cannot leave out one extension, so it is told to discover none and given the list.
export const extensionArguments = paths => (paths ? ['--no-extensions', ...paths.flatMap(path => ['--extension', path])] : []);
