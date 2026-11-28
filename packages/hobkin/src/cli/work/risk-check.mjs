import { answerDecision, fileDecision, latestAnswer, openDecisions } from '../decisions.mjs';
import { checkBrief, checkChoice, preDeployCheck } from './pre-deploy-check.mjs';
import { readItems } from './store.mjs';
import { gitOrNothing } from './tree.mjs';

function riskyChanges(root, slug, open) {
  const native = new Map(readItems(root, slug).filter(item => item.reviewedRisk?.head && !['dropped', 'merged'].includes(item.state))
    .map(item => [item.reviewedRisk.head, item.reviewedRisk.reason]));
  const current = new Map();
  for (const unit of open) {
    if (!unit.sha || unit.headHere === false) continue;
    const gradedRisk = unit.safety?.grade === 'risky' && !unit.safety.stale;
    if (native.has(unit.sha) || gradedRisk) current.set(unit.sha, { unit, reason: native.get(unit.sha) ?? unit.safety?.reason });
  }
  return current;
}

/** A survey proposes a check; it never calls a runner or changes a deploy record. */
export async function offerRiskChecks(root, slug, repo, { open, readAt }, now) {
  const current = riskyChanges(root, slug, open);
  const offered = new Set();
  for (const decision of openDecisions(root)) {
    const to = decision.answerTo;
    if (to?.kind !== 'risk-check' || to.slug !== slug) continue;
    if (current.has(to.check.commit)) offered.add(to.check.commit);
    else answerDecision(root, decision.id, 'later', now);
  }
  for (const [head, risk] of current) {
    const key = `risk-check:${slug}:${head}`;
    if (offered.has(head) || latestAnswer(root, key)) continue;
    const base = readAt.tip && await gitOrNothing(repo, 'merge-base', readAt.tip, head);
    const check = await preDeployCheck(repo, slug, head, base || null, 'change base');
    const reason = String(risk.reason || 'No further detail recorded.').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 200);
    fileDecision(root, {
      key, from: 'Work mode', tldr: `Check a risky change on ${slug}?`,
      question: `Review rated ${risk.unit.branch} at ${head.slice(0, 7)} risky: ${reason}\n${check.summary}\nOptional local walkthrough only. Nothing runs until you choose it.`,
      choices: [{ value: 'later', label: 'Skip this revision' }, checkChoice(check.mode)],
      answerTo: { kind: 'risk-check', slug, check },
    }, now);
  }
}

export async function answerRiskCheck(root, repo, open, { slug, check }, value) {
  if (value !== checkChoice(check.mode).value) return { ok: true, message: 'Skipped this revision.' };
  const unit = riskyChanges(root, slug, open).get(check.commit)?.unit;
  if (!unit || (unit.kind === 'branch' && await gitOrNothing(repo, 'rev-parse', '--verify', `refs/heads/${unit.branch}`) !== check.commit)) {
    return { ok: true, message: 'The risky revision is no longer current. No check started.' };
  }
  const handOffText = `${checkBrief(slug, check)} Confirm ${unit.url ?? unit.branch} still names that reviewed head before setup. Limit the check to the reported risk and affected journeys.`;
  return { ok: true, handOffText, message: 'Only the local check goes to Chat.' };
}
