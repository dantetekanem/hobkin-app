import { movesFinishedWork, ownerView, readItems, runnableStates, updateItem } from './store.mjs';

// Only issue pickup sets this field. A link in the brief or proof is not the source of the work.
export const queuedIssue = item => item?.issue && runnableStates.includes(item.state) && !movesFinishedWork(item);

async function confirmedClosed(gh, { repo, number }) {
  try {
    const path = `repos/${repo}/issues/${number}`;
    const source = JSON.parse(await gh(['api', path, '--hostname', 'github.com']));
    // The REST issues endpoint also returns pull requests.
    return source?.number === number && source.state === 'closed' && !source.pull_request;
  } catch {
    return false; // Missing, unauthorized or offline is not closed.
  }
}

const AT_ONCE = 4;

export async function retireClosedIssues(root, slug, { gh, now }) {
  const queued = readItems(root, slug).filter(queuedIssue);
  if (!queued.length) return [];
  const initialRunning = new Set(ownerView(root, now).running.filter(run => run.slug === slug).map(run => run.item));
  const eligible = queued.filter(item => !initialRunning.has(item.id));
  if (!eligible.length) return [];

  // Deduplicate identical `(repo, number)` queries and run them with bounded concurrency.
  const uniqueIssues = new Map();
  for (const item of eligible) {
    const key = `${item.issue.repo}#${item.issue.number}`;
    if (!uniqueIssues.has(key)) uniqueIssues.set(key, item.issue);
  }
  const entries = [...uniqueIssues.entries()];
  const closedByKey = new Map();
  let next = 0;
  const worker = async () => {
    while (next < entries.length) {
      const [key, issue] = entries[next++];
      closedByKey.set(key, await confirmedClosed(gh, issue));
    }
  };
  await Promise.all(Array.from({ length: Math.min(AT_ONCE, entries.length) }, worker));

  const dropped = [];
  const runningNow = id => ownerView(root, now).running.some(run => run.slug === slug && run.item === id);
  for (const item of eligible) {
    const key = `${item.issue.repo}#${item.issue.number}`;
    if (!closedByKey.get(key)) continue;

    // A run may have started or finished while GitHub answered.
    const current = readItems(root, slug).find(({ id }) => id === item.id);
    if (!queuedIssue(current) || current.state !== item.state || runningNow(item.id)) continue;
    const { repo, number } = item.issue;
    updateItem(root, slug, item.id, { state: 'dropped', reason: `GitHub closed ${repo}#${number}.` }, now);
    dropped.push({ slug, id: item.id });
  }
  return dropped;
}
