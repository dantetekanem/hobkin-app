// Offline diagnostic only. Never import a pass, merge, writer or default gh client here.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { assertReview } from '../../packages/hobkin/src/cli/work/classified.mjs';
import { whyWorkModeWaits } from '../../packages/hobkin/src/cli/work/controls.mjs';
import { holdsOf } from '../../packages/hobkin/src/cli/work/yolo-pass.mjs';
import { explicitPullHolds, pullHolds } from '../../packages/hobkin/src/cli/work/yolo-pulls.mjs';
import { everyProjectPatch, RULE_DEFAULTS } from '../../packages/hobkin/src/cli/work/yolo-rules.mjs';
import { defaultBranch } from '../../packages/hobkin/src/cli/work/tree.mjs';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const unknown = reason => ({ state: 'unknown', reasons: [reason] });
const hold = reasons => ({ state: 'hold', reasons });
const eligible = { state: 'eligible', reasons: [] };
const both = decision => ({ current: decision, proposed: decision });
const matches = (row, capture) => ['at', 'project', 'item', 'head'].every(k => row[k] && row[k] === capture?.[k]);
const keys = (obj, fields) => fields.every(k => obj && Object.hasOwn(obj, k) && obj[k] !== undefined);
const bool = v => typeof v === 'boolean';
const nonnegative = v => Number.isSafeInteger(v) && v >= 0;
const missing = 'Incomplete decision-time evidence';

// holdsOf accepts defaults for the live caller. A missing historical input must not inherit those defaults.
function complete(c) {
  const a = c.asked, u = a?.unit, h = c.host, v = h?.view;
  const pass = c.pass, mode = pass?.mode;
  if (!keys(mode, ['enabled', 'pausedAt', 'usagePause', 'subscriptionPause']) || !bool(mode.enabled)) return false;
  if (![mode.usagePause, mode.subscriptionPause].every(pause => pause === null || Number.isFinite(Date.parse(pause?.until)))) return false;
  if (!Array.isArray(pass.priorMergeHeads) || !pass.priorMergeHeads.every(head => /^[0-9a-f]{40}$/.test(head))) return false;
  if (!keys(a?.item, ['yoloPull'])) return false;
  const note = a.item.yoloPull;
  if (note !== null && (!note?.head || (note.triedAt && !Number.isFinite(Date.parse(note.triedAt))))) return false;
  return a && [a.yolo?.on, a.on, a.project?.paused, a.readiness?.ready,
    a.landable, a.ownReadiness, u?.draft, u?.conflict, u?.headHere].every(bool) &&
    keys(a, ['proof']) && keys(a.row, ['holds']) && keys(a.item, ['id','pr','branch','state','kind']) && keys(a.item.launch, ['undo']) &&
    [a.unmodeled, a.models, a.readiness.brokenModels, u.paths, u.deletedTests].every(Array.isArray) &&
    keys(u, ['sha','branch','kind','url','review','ci','area']) && [u.size?.files,u.size?.additions,u.size?.deletions].every(nonnegative) &&
    keys(a.rules, Object.keys(RULE_DEFAULTS)) && a.item.state === 'pr' && u.kind === 'pr' && u.branch === a.item.branch &&
    h.defaultBranch && h.user && keys(v, ['url','state','isDraft','author','headRefName','headRefOid','baseRefName','isCrossRepository','mergeable','mergeStateStatus','reviewDecision']) &&
    Array.isArray(v.statusCheckRollup) && v.statusCheckRollup.every(check => check && (check.name || check.context)) &&
    Array.isArray(h.required) && h.required.every(check => check?.name && check.bucket) &&
    bool(h.queue?.data?.repository?.pullRequest?.isMergeQueueEnabled) && bool(h.queue.data.repository.pullRequest.isInMergeQueue) && !h.queue.errors;
}

function planDenial(error) {
  if (error?.code !== 1 || error.signal || error.killed) return false;
  let pages;
  try { pages = JSON.parse(error.stdout); } catch { return false; }
  return Array.isArray(pages) && pages.length === 1 && pages[0]?.status === '403' &&
    pages[0].message === 'Upgrade to GitHub Pro or make this repository public to enable this feature.';
}

// pullHolds' only non-tape read is local git's default branch. Never open the project's live checkout.
// Require the replay checkout to agree with the *recorded* default; a local default alone proves nothing.
function reader(h, disabled) {
  const where = new URL(h.view.url), [owner, name] = where.pathname.slice(1).split('/');
  const prefix = `repos/${owner}/${name}`, base = h.defaultBranch;
  return async args => {
    const last = args.at(-1);
    if (args[0] === 'pr' && args[2] === h.view.url) {
      if (args[1] === 'view') return JSON.stringify(h.view);
      if (args[1] === 'checks' && args.includes('--required')) return JSON.stringify(h.required);
    }
    if (args[0] === 'api' && args[2] === where.host) {
      if (last === `${prefix}/branches/${base}`) return JSON.stringify(h.branch);
      if (last === `${prefix}/rules/branches/${base}`) {
        if (disabled) return '[[]]';
        if (h.rules?.error) throw Object.assign(Error('Recorded rules error'), h.rules.error);
        return JSON.stringify(h.rules?.pages);
      }
      if (args[3] === 'graphql') return JSON.stringify(h.queue);
      // An app-pinned check needs the original paginated, head-specific response, not just its name.
      if (last.startsWith(`${prefix}/commits/${h.head}/check-runs?`) && Object.hasOwn(h.checkRuns ?? {}, last)) return JSON.stringify(h.checkRuns[last]);
    }
    throw Error('No response on offline tape');
  };
}

export async function compare(row) {
  if (!Array.isArray(row.holds) || !row.holds.every(s => typeof s === 'string' && s.length)) throw Error('Expected recorded independent hold reasons');
  if (row.holds.length) return both(hold(row.holds));
  const c = row.capture;
  if (!c && row.recordedRulesHold === "hobkin cannot list this branch's required checks, and merging on GitHub's own state alone is turned off") {
    return { current: hold([row.recordedRulesHold]), proposed: unknown('No decision-time host responses to distinguish plan restriction from access denial') };
  }
  if (![c, c?.host, c?.asked?.observation, c?.pass].every(part => matches(row, part)) || !Number.isFinite(Date.parse(row.at)) || !/^[a-f0-9]{40}$/.test(row.head)) return both(unknown(missing));
  if (!complete(c)) return both(unknown(missing));
  const { asked: a, host: h } = c;
  if (a.item.id !== row.item || a.row.item !== row.item || a.row.slug !== row.project || a.project.slug !== row.project ||
      a.unit.sha !== row.head || h.view.url !== a.unit.url) return both(unknown('Capture belongs to another candidate'));
  if (h.rules?.error && h.rules?.pages) return both(unknown('Conflicting rules responses'));
  let reasons;
  try {
    everyProjectPatch({}, a.rules); // Native setting validation only; no store or write.
    if (a.item.review) {
      assertReview(a.item.review);
      const graded = Date.parse(a.item.review.at);
      if (!Number.isFinite(graded) || graded > Date.parse(row.at)) return both(unknown('Rating not available at decision time'));
    }
    reasons = [...holdsOf(a)].map(x => x.why);
  } catch {
    return both(unknown('Invalid policy, rating or survey evidence'));
  }
  if (a.item.review?.head !== row.head) reasons.push('No rating at the exact head');
  const now = Date.parse(row.at);
  const workHold = whyWorkModeWaits(c.pass.mode, now);
  if (workHold) reasons.push(workHold);
  if (c.pass.priorMergeHeads.length >= a.rules.mergesAPass) reasons.push('Project reached its merge limit for this pass');
  const note = a.item.yoloPull;
  if (note?.head === row.head && note.tried && (!note.triedAt || now - Date.parse(note.triedAt) < 86_400_000)) reasons.push('Already tried at this head');
  if (reasons.length) return both(hold(reasons));
  if (await defaultBranch(repo) !== h.defaultBranch) return both(unknown('Recorded default branch unavailable in replay checkout'));
  const fresh = gh => pullHolds({ gh, repo, item: a.item, unit: a.unit, user: h.user });
  const gh = reader(h, false), original = await fresh(gh);
  if (typeof original === 'string') return both(hold([original]));
  // The explicit read already verifies the branch name, both off flags, enforcement, empty contexts/checks,
  // no contradictory required checks, CLEAN, queue state, paginated rules and app identity. It cannot replace YOLO's own read.
  const strict = await explicitPullHolds({ gh, repo, view: h.view, address: h.view.url, head: row.head });
  if (!original) return both(strict ? unknown(strict) : eligible);
  // The optional unlisted fallback has its own prior-pass gate. Never infer it from a single capture.
  const current = a.rules.mergeWhenChecksUnlisted ? unknown('Unlisted-check fallback not replayed') : hold([original.relied]);
  if (!planDenial(h.rules?.error) || strict) return { current, proposed: current };
  const proposed = await fresh(reader(h, true));
  return { current, proposed: proposed === null ? eligible : unknown('Fresh checks did not clear') };
}

if (import.meta.main) {
  const rows = readFileSync(0, 'utf8').split(/\r?\n/).filter(Boolean).map(line => JSON.parse(line));
  const newlyEligible = new Set();
  const counts = {
    observations: rows.length, items: new Set(rows.map(r => `${r.project}:${r.item}`)).size,
    current: {}, proposed: {}, changed: [], withoutHostTape: 0, holdReasons: {}, unknownReasons: {},
  };
  for (const row of rows) {
    const pair = await compare(row);
    if (!row.capture?.host) counts.withoutHostTape++;
    for (const policy of ['current','proposed']) {
      const state = pair[policy].state;
      counts[policy][state] = (counts[policy][state] ?? 0) + 1;
    }
    for (const reason of new Set(pair.current.reasons)) {
      if (pair.current.state === 'hold') counts.holdReasons[reason] = (counts.holdReasons[reason] ?? 0) + 1;
    }
    for (const policy of ['current','proposed']) {
      if (pair[policy].state !== 'unknown') continue;
      for (const reason of pair[policy].reasons) {
        const key = `${policy}: ${reason}`;
        counts.unknownReasons[key] = (counts.unknownReasons[key] ?? 0) + 1;
      }
    }
    if (pair.current.state === 'hold' && pair.proposed.state === 'eligible') newlyEligible.add(`${row.project}:${row.item}`);
    if (pair.current.state !== pair.proposed.state) counts.changed.push({ project: row.project, item: row.item, at: row.at, head: row.head, ...pair });
  }
  console.log(JSON.stringify({ ...counts, provenNewlyEligibleItems: [...newlyEligible] }, null, 2));
}
