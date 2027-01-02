import { openDecisions } from '../decisions.mjs';
import { acceptanceCriteria, passedCriteria } from './controls.mjs';
import { readItems } from './store.mjs';
import { gitOrNothing } from './tree.mjs';

function checkProgress(item, head, before) {
  const assigned = acceptanceCriteria(item?.brief);
  const acceptance = head && item?.acceptance?.head === head ? item.acceptance : null;
  // With no assigned checklist, pin the first check plan. Adding rows later cannot buy turns.
  let plan = before?.plan ?? [];
  if (!assigned.length && !plan.length && Array.isArray(acceptance?.checks)) {
    plan = [...new Set(acceptance.checks.map(row => row?.criterion).filter(name => typeof name === 'string' && name.trim()))];
  }
  const previous = before && head === before.head ? before.passed ?? [] : [];
  const current = passedCriteria(assigned.length ? assigned : plan, acceptance);
  const counts = list => {
    const map = new Map();
    for (const entry of list) map.set(entry, (map.get(entry) ?? 0) + 1);
    return map;
  };
  const prevCounts = counts(previous);
  const nextCounts = counts(current);
  const passed = [...previous];
  for (const [check, count] of nextCounts) {
    const extra = count - (prevCounts.get(check) ?? 0);
    for (let i = 0; i < extra; i += 1) passed.push(check);
  }
  return { advanced: passed.length > previous.length, passed, ...(plan.length ? { plan } : {}) };
}

function checkpointRecord({ waiting, reported, repeated }) {
  if (waiting) return 'waiting';
  if (!reported) return 'missing';
  return repeated ? 'unchanged' : 'recorded';
}

export const MAX_CONTINUATIONS = 4;

// A clean process exit says nothing about whether the assigned item finished. Read its own
// record before the runtime admits the receipt, edits a report, or notifies any readers.
export async function admitWorkResult(root, { slug, item: id, cwd, continuations = 0 }, result) {
  if (result.status !== 'completed') return result;
  const item = readItems(root, slug).find(row => row.id === id);
  const decision = openDecisions(root).find(({ answerTo }) => answerTo?.kind === 'work' && answerTo.slug === slug && answerTo.item === id);
  if (!decision && ['branch', 'pr', 'done', 'dropped', 'merged'].includes(item?.state)) return result;

  const before = item?.workCheckpoint;
  const reported = item?.state === 'open' && typeof item.proof === 'string' && item.proof.trim() && typeof item.left === 'string' && item.left.trim();
  const head = reported && await gitOrNothing(cwd, 'rev-parse', '--verify', 'HEAD');
  const { advanced: newCheck, ...checks } = checkProgress(head ? item : null, head || before?.head, before);
  const advanced = reported && (!before || newCheck || (head ? head !== before.head : item.proof !== before.proof));
  const misses = advanced ? 0 : (before?.misses ?? 0) + 1;
  const blocker = reported && item.blockedOn;
  const capReached = continuations >= MAX_CONTINUATIONS;
  const held = Boolean(decision || blocker) || capReached || misses >= 2 || (reported && !advanced) || !item;
  const seen = before?.notices ?? [];
  const finding = reported ? item.finding : null;
  // A real decision already has its own card. A run can report a new finding without
  // turning the rest of its assignment into a success. Otherwise keep progress on the item.
  const findingKey = finding?.key ? `finding:${finding.key}` : null;
  const newFinding = findingKey && !seen.includes(findingKey);
  let key = null;
  if (!decision && !blocker) {
    if (newFinding) key = findingKey;
    else if (capReached) key = 'hold:continuation-limit';
    else if (held) key = 'hold:no-progress';
  }
  const quiet = !key || seen.includes(key);
  const record = checkpointRecord({ waiting: decision || item?.blockedOn, reported, repeated: !newFinding && !advanced && item?.proof === before?.proof });
  const rawError = String(item?.left || result.text || 'The run ended without recording an outcome.').trim().split('\n')[0].slice(0, 500);
  const capNote = `Reached the per-session continuation limit (${MAX_CONTINUATIONS}) while still open.`;
  const lastError = capReached && !decision && !blocker
    ? `${capNote}${rawError ? ` ${rawError}` : ''}`.slice(0, 500)
    : rawError;
  const reason = capReached
    ? `Reached the continuation limit (${MAX_CONTINUATIONS})`
    : record === 'recorded' ? 'Checks recorded; acceptance is still incomplete' : 'No new evidence';
  const message = newFinding ? finding.message : `${reason} for ${item?.title ?? id}. Review the last checkpoint before retrying: ${lastError}`;
  const workCheckpoint = {
    record, quiet, held, resume: !held, misses, lastError,
    ...(capReached ? { continuations, limitReached: true } : {}),
    ...(blocker && !decision ? { blockedOn: blocker } : {}),
    ...(before?.lastBaseCheck ? { lastBaseCheck: before.lastBaseCheck } : {}),
    ...checks,
    head: head || before?.head || null,
    proof: item?.proof ?? '',
    notices: quiet ? seen : [...seen, key],
  };
  return { ...result, status: 'incomplete', workCheckpoint, text: quiet ? result.text : message };
}
