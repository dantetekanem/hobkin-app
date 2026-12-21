import { assertLandsFirst, handOff, isFinished, reply, toldOf, whyProjectWaits } from './controls.mjs';
import { findItem, findProject, nameOf } from './names.mjs';
import { oneRead } from './one-read.mjs';
import { REFRESH_HANDED_OFF, refreshHandOff } from './reads.mjs';
import { ownerView, paths, readItems, readProjects, retryItem, runnableStates, updateItem } from './store.mjs';
import { gitOrNothing } from './tree.mjs';
import { pullNow } from './unmerged.mjs';

export { REFRESH_HANDED_OFF };

const DID = 'asked to refresh it for review';
const refreshNote = head => [
  head && `Start only from ${head}. If the branch or PR moved, stop and report it.`,
  'Rebase onto the latest default branch. Resolve conflicts preserving both sides’ intent. Make no unrelated changes.',
  'Rerun the checks and record fresh proof on the resulting commit. Report any blocker instead of claiming success.',
  'Return the change for fresh review and approval. Do not merge.',
].filter(Boolean).join(' ');

// An older agent's done item can still have a waiting branch. A user-closed one stays closed.
const waitsForReview = item => !item.closedByUser && (isFinished(item) || item.state === 'done');

function available(root, reference, id, now) {
  const project = findProject(root, reference);
  const item = findItem(root, project, id);
  if (item.refreshForReview || Date.parse(item.withMainAgent?.until) > now) {
    throw Error(`Another request already owns "${item.title}". No second refresh was started.`);
  }
  if (!waitsForReview(item) || !item.branch) throw Error(`"${item.title}" is ${item.state}, so there is no branch to refresh.`);
  if (ownerView(root, now).running.some(run => run.slug === project.slug && run.item === item.id)) {
    throw Error(`"${item.title}" is already running. hobkin work cancel ${item.id} stops it.`);
  }
  assertLandsFirst(root, project, item);
  return { project, item };
}

/** The existing refreshMerge action authorizes an update, never landing a commit the user has not seen. */
export async function refreshThenMerge(root, reference, id, { head = null, expectedPr = null, now = Date.now(), gh } = {}) {
  const before = available(root, reference, id, now);
  const { project, item } = before;
  const moved = () => { throw Error(`"${item.title}" moved since it was offered, so no refresh was started. Review it again.`); };
  if (expectedPr && item.pr !== expectedPr) moved();
  if (head !== null) {
    if (typeof head !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(head)) moved();
    const repo = project.path ?? paths(root, project.slug).clone;
    if (item.pr || item.state === 'pr') {
      const pull = item.pr && await pullNow(item.pr, repo, gh);
      if (pull?.state !== 'OPEN' || pull.url !== item.pr || pull.headRefName !== item.branch || pull.headRefOid !== head) moved();
    }
    // The worker edits the local branch, even for a PR. Recheck ownership after the asynchronous reads.
    const tip = await gitOrNothing(repo, 'rev-parse', '--verify', '--quiet', `refs/heads/${item.branch}^{commit}`);
    if (tip !== head || JSON.stringify(available(root, reference, id, now)) !== JSON.stringify(before)) moved();
  }

  const asked = refreshNote(head);
  const held = whyProjectWaits(root, project, now);
  const cleared = { mergeWhenFresh: null, explicitMergeHead: null };
  if (held) return handOff(root, { project, item, why: held, now, also: cleared }, {
    asked, doing: REFRESH_HANDED_OFF, did: DID,
    to: named => `update ${named}, rerun checks and return it for fresh review and approval`,
  });

  const refreshForReview = { at: new Date(now).toISOString() };
  updateItem(root, project.slug, item.id, { ...cleared, withMainAgent: null, workNote: asked, refreshForReview }, now);
  retryItem(root, project.slug, item.id, now);
  const message = `Queued "${item.title}" on ${nameOf(project)} for refresh. An agent will rebase it and rerun checks. It needs fresh review and approval before merging.`;
  return reply(message, { told: toldOf(project, item, DID, message) });
}

/** Retire old merge requests, including those persisted before an upgrade. A run reporting back is not proof it succeeded. */
export async function mergeRefreshed(root, { now = Date.now() } = {}) {
  return oneRead(() => {
    const running = new Set(ownerView(root, now).running.map(run => `${run.slug}\0${run.item}`));
    const results = [];
    for (const project of readProjects(root)) {
      const { slug } = project;
      for (const item of readItems(root, slug)) {
        const hand = refreshHandOff(item.withMainAgent) ? item.withMainAgent : null;
        if (!hand && !item.refreshForReview && !item.mergeWhenFresh) continue;
        const change = {};
        if (hand) {
          if (!waitsForReview(item) || !(Date.parse(hand.until) > now)) change.withMainAgent = null;
          else if (hand.doing !== REFRESH_HANDED_OFF) change.withMainAgent = { ...hand, doing: REFRESH_HANDED_OFF };
        }
        if (item.mergeWhenFresh) change.mergeWhenFresh = null;
        if (item.refreshForReview || item.mergeWhenFresh) {
          if (runnableStates.includes(item.state) || running.has(`${slug}\0${item.id}`)) {
            if (!item.refreshForReview) change.refreshForReview = { at: item.mergeWhenFresh.at };
          } else {
            change.refreshForReview = null;
            if (isFinished(item) && !item.closedByUser) {
              const message = `"${item.title}" on ${nameOf(project)} needs fresh review and approval before merging. Check the latest commit and its proof.`;
              results.push(reply(message, { told: toldOf(project, item, 'returned it for review', message) }));
            }
          }
        }
        if (Object.keys(change).length) updateItem(root, slug, item.id, change, now);
      }
    }
    return results;
  });
}
