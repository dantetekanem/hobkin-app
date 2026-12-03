import { randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadConfig } from './config.mjs';
import { runHarness } from './harnesses.mjs';
import { tierBinding, tierNames } from './tiers.mjs';

const clarification = () => ({ kind: 'answer', text: 'Could you clarify the work you want me to do and which project it is for?' });
const boundedText = (value, max) => typeof value === 'string' && !!value.trim() && Buffer.byteLength(value) <= max;
const hasKeys = (value, keys) => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function readSuggestion(output, ids) {
  if (!boundedText(output, 20000)) return clarification();
  let value;
  try { value = JSON.parse(output); } catch { return clarification(); }
  if (hasKeys(value, ['kind', 'text']) && value.kind === 'answer' && boundedText(value.text, 16000)) {
    return { kind: 'answer', text: value.text.trim() };
  }
  if (!hasKeys(value, ['kind', 'tier', 'projectIds', 'scratch', 'testing']) || value.kind !== 'work'
    || !tierNames.includes(value.tier) || !Array.isArray(value.projectIds) || value.projectIds.length > 10
    || value.projectIds.some(id => !ids.has(id)) || new Set(value.projectIds).size !== value.projectIds.length
    || typeof value.scratch !== 'boolean' || typeof value.testing !== 'boolean'
    || (value.scratch && value.projectIds.length > 0)) return clarification();
  return value;
}

/** One tool-free turn on Fast, not an execution decision or permission. */
export async function classifyFirstPrompt({ root, text, projects, signal }, { config, run = runHarness } = {}) {
  signal?.throwIfAborted();
  if (!boundedText(text, 32000) || !Array.isArray(projects) || projects.length > 250) throw Error('Invalid first-prompt input.');
  const ids = new Set();
  const catalog = projects.map(project => {
    if (!boundedText(project?.id, 256) || !boundedText(project?.label, 512) || ids.has(project.id)) throw Error('Invalid first-prompt project catalog.');
    ids.add(project.id);
    return { id: project.id, label: project.label };
  });
  const prompt = JSON.stringify({ text, projects: catalog });
  if (!boundedText(prompt, 100000)) throw Error('First-prompt input is too large.');
  config ??= loadConfig(root);
  if (config.launcher?.managedExtensions) throw Error('This launcher requires extensions; Auto needs a tool-free Fast model. Use Manual.');
  const { model, effort, follows } = tierBinding(config, 'fast');
  if (!model || (follows === 'background' && (config.background.harness ?? 'pi') !== 'pi')) throw Error('No configured Fast Pi model.');
  const cwd = await mkdtemp(join(tmpdir(), 'hobkin-auto-route-'));
  try {
    const timeout = AbortSignal.timeout(60000);
    const boundedSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    const result = await run({
      id: randomUUID(), harness: 'pi', model, effort, purpose: 'auto-route', cwd, prompt,
      sessionFile: join(cwd, 'route.jsonl'), launcher: config.launcher, providerExtensions: config.providerExtensions, signal: boundedSignal,
    });
    boundedSignal.throwIfAborted();
    if (result?.status !== 'completed') throw Error('Fast model did not return a first-prompt suggestion.');
    return readSuggestion(result.text, ids);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}
