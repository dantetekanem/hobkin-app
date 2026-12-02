import { fileDecision, latestAnswer, openDecisions, recordedDecision, retireDecision } from '../decisions.mjs';
import { checkBrief, checkChoice, preDeployCheck } from './pre-deploy-check.mjs';
import { paths, readItems, readProject } from './store.mjs';
import { branchComparison } from './tree.mjs';
import { pullNow } from './unmerged.mjs';

/** A published change belongs to the base and head of its pull request, not to a local branch of the same name. */
export async function riskComparison(repo, { branch, pr }, gh) {
  if (!pr) return branchComparison(repo, branch);
  const pull = await pullNow(pr, repo, gh);
  const head = pull?.headRefOid;
  if (!head || pull.url !== pr) return { head: null, status: 'unknown' };
  if (pull.state === 'MERGED' || pull.state === 'CLOSED') return { head, status: 'closed' };
  if (pull.state !== 'OPEN' || !Number.isInteger(pull.changedFiles)) return { head, status: 'unknown' };
  return { head, status: pull.changedFiles > 0 ? 'pending' : 'empty' };
}

const surveyTarget = unit => ({ branch: unit.branch, pr: unit.kind === 'pr' ? unit.url : null });

function riskyChanges(root, slug, open) {
  const native = new Map(readItems(root, slug).filter(item => item.reviewedRisk?.head && !['dropped', 'merged'].includes(item.state))
    .map(item => [item.reviewedRisk.head, item.reviewedRisk.reason]));
  const current = new Map();
  for (const unit of open) {
    if (!unit.sha || !unit.diffBase || unit.headHere === false || unit.homeActionable === false) continue;
    const gradedRisk = unit.safety?.grade === 'risky' && !unit.safety.stale;
    if (native.has(unit.sha) || gradedRisk) current.set(unit.sha, { unit, reason: native.get(unit.sha) ?? unit.safety?.reason });
  }
  return current;
}

/** Retire only this item's native risk offer, never its answer or a different project's similarly named item. */
export async function currentRiskAction(root, card, now = Date.now()) {
  const { slug, item: id, head: pin } = card.answerTo.risk;
  if (card.key !== `risk:${slug}:${id}`) return false;
  const item = readItems(root, slug).find(row => row.id === id);
  if (!item) return false;
  const reviewed = pin ?? item.reviewedRisk?.head;
  let evidence;
  let current = false;
  if (['merged', 'declined', 'dropped'].includes(item.state) || item.closedByUser) evidence = 'The item is closed; this review offer no longer applies.';
  else if (item.branch || item.pr) {
    const repo = readProject(root, slug)?.path ?? paths(root, slug).clone;
    const { head, status } = await riskComparison(repo, item);
    if (['integrated', 'empty', 'closed'].includes(status)) evidence = `No pending changes at ${head}.`;
    else if (status === 'pending' && reviewed && reviewed !== head) evidence = `The reviewed revision was replaced by ${head}.`;
    else current = ['branch', 'pr'].includes(item.state) && status === 'pending' && head === reviewed;
  }
  const row = recordedDecision(root, card.id);
  if (!row || row.retiredAt || row.answer !== undefined || row.answerTo?.risk?.head !== pin) return false;
  const latest = readItems(root, slug).find(entry => entry.id === id);
  if (!latest || latest.updatedAt !== item.updatedAt || latest.pr !== item.pr || latest.branch !== item.branch || latest.state !== item.state || latest.reviewedRisk?.head !== item.reviewedRisk?.head) return false;
  if (evidence) retireDecision(root, card.id, evidence, now);
  return current;
}

/** A survey proposes a check; it never calls a runner or changes a deploy record. */
export async function offerRiskChecks(root, slug, repo, { open }, now) {
  const current = riskyChanges(root, slug, open);
  for (const [head, { unit }] of current) {
    const comparison = await riskComparison(repo, surveyTarget(unit));
    if (comparison.status !== 'pending' || comparison.head !== head) current.delete(head);
  }
  const offered = new Set();
  for (const decision of openDecisions(root)) {
    const to = decision.answerTo;
    if (to?.kind === 'action' && to.risk?.slug === slug) await currentRiskAction(root, decision, now);
    if (to?.kind !== 'risk-check' || to.slug !== slug) continue;
    if (current.has(to.check.commit)) offered.add(to.check.commit);
    else {
      const unit = open.find(entry => entry.sha === to.check.commit);
      const target = to.target ?? (unit && surveyTarget(unit));
      if (target && (await riskComparison(repo, target)).status !== 'unknown') retireDecision(root, decision.id, 'The survey no longer shows a reviewed pending change at this revision.', now);
    }
  }
  for (const [head, risk] of current) {
    const key = `risk-check:${slug}:${head}`;
    if (offered.has(head) || latestAnswer(root, key)) continue;
    const base = risk.unit.diffBase;
    const check = await preDeployCheck(repo, slug, head, base || null, 'change base');
    const reason = String(risk.reason || 'No further detail recorded.').replace(/[\x00-\x1f\x7f-\x9f]/g, ' ').slice(0, 200);
    fileDecision(root, {
      key, from: 'Work mode', tldr: `Check a risky change on ${slug}?`,
      question: `Review rated ${risk.unit.branch} at ${head.slice(0, 7)} risky: ${reason}\n${check.summary}\nOptional local walkthrough only. Nothing runs until you choose it.`,
      choices: [{ value: 'later', label: 'Skip this revision' }, checkChoice(check.mode)],
      answerTo: { kind: 'risk-check', slug, check, target: surveyTarget(risk.unit) },
    }, now);
  }
}

export async function answerRiskCheck(root, repo, open, { slug, check }, value) {
  if (value !== checkChoice(check.mode).value) return { ok: true, message: 'Skipped this revision.' };
  const unit = riskyChanges(root, slug, open).get(check.commit)?.unit;
  const comparison = unit && await riskComparison(repo, surveyTarget(unit));
  if (comparison?.status !== 'pending' || comparison.head !== check.commit) {
    return { ok: true, message: 'The risky revision is no longer current. No check started.' };
  }
  const handOffText = `${checkBrief(slug, check)} Confirm ${unit.url ?? unit.branch} still names that reviewed head before setup. Limit the check to the reported risk and affected journeys.`;
  return { ok: true, handOffText, message: 'Only the local check goes to Chat.' };
}
