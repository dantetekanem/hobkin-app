import { findItem, findProject, nameOf } from './names.mjs';
import { oneRead } from './one-read.mjs';
import { readRunGuide, requestRunGuide } from './run-guide.mjs';
import { isGoal, readItems } from './store.mjs';
import { readyItems, saysDoneButWaits } from './reads.mjs';
import { readUnmerged } from './unmerged.mjs';
import { firstStepOf } from './guide-directions.mjs';

/** An explicit native guide press. No implicit request from a read or a pipe. */
export async function requestGuideCommand(root, args, input) {
  if (args.length !== 1 || !args[0] || args[0].startsWith('-')) throw Error('Usage: hobkin work guide request <project>');
  let text = '';
  if (input && !input.isTTY) for await (const chunk of input) text += chunk;
  if (text.trim()) throw Error('A guide request takes no piped input. Use work guide <project> to record a run.');
  return requestRunGuide(root, args[0]);
}

/** Exact item's saved branch/PR and the native guide; directions are for the user, never executed. */
export function tryItPreview(root, reference, id) {
  return oneRead(() => {
    const project = findProject(root, reference);
    const item = findItem(root, project, id);
    const guide = readRunGuide(root, reference);
    const base = { slug: project.slug, project: nameOf(project), item: item.id, key: `${project.slug}:${item.id}`, title: item.title, at: item.updatedAt ?? null, guide };
    const unavailable = (reason, state = 'not-ready') => ({ ...base, state, reason, commands: [] });
    if (isGoal(project)) return unavailable(guide.refused, 'unsupported');
    const units = readUnmerged(root).projects[project.slug]?.open ?? [];
    const items = readItems(root, project.slug);
    const eligible = project.state === 'chosen' && !item.closedByUser && !(item.closedPr && !item.pr)
      && (['branch', 'pr'].includes(item.state)
        || saysDoneButWaits(item, items, units)
        || (Boolean(item.left && item.branch) && Boolean(readyItems(root).find(row => row.slug === project.slug && row.item === item.id))));
    if (!eligible) {
      return unavailable('This item is not a finished change available to try.');
    }
    const branch = item.branch ?? null, pr = item.pr ?? null;
    const unit = units.find(unit => unit.branch === branch && (!pr || unit.kind === 'pr' && unit.url === pr));
    const step = firstStepOf({ branch, pr });
    return { ...base, branch, pr, head: unit?.sha ?? null, state: !step.commands.length || !guide.text ? 'not-ready' : 'ready',
      reason: !step.commands.length ? 'This change has no branch or pull request to bring in.' : !guide.text ? 'No run guide yet.' : null,
      kind: step.kind, commands: step.commands, handoff: 'Directions only; the user performs any checkout, fetch, or run in their own checkout.' };
  });
}
