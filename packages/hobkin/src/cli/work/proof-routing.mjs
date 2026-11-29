import { existsSync, mkdirSync, readdirSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { readItems } from './store.mjs';

const numbered = /^_specs\/\d{3}-[\w-]+\/spec\.md$/;
const manifest = /^_specs\/\d{3}-[\w-]+\/proof-coverage\.json$/;
const modulePath = /^_specs\/tla\/(?:[\w-]+\/)+[\w-]+\.tla$/;
const testPath = /^(?:[\w-]+\/)*(?:test|tests|__tests__)\/(?:[\w-]+\/)*[\w.-]+\.(?:test|spec)\.[cm]?[jt]sx?$/;
const listOf = (list, pattern) => Array.isArray(list) && list.length > 0 && list.every(path => typeof path === 'string' && pattern.test(path));
export const isProofCoverage = receipt => receipt && numbered.test(receipt.spec) && listOf(receipt.models, modulePath) && listOf(receipt.tests, testPath);

// Free text can make a legacy request wait, never make it eligible. Detect new work by the reviewed diff.
export function proofHold(item, unit, models, project) {
  const paths = unit.paths ?? [];
  const receipt = item.review?.proofCoverage;
  if (!receipt && !paths.some(path => manifest.test(path)) && !(paths.some(path => numbered.test(path)) && paths.some(path => modulePath.test(path)))
      && !/^prove \d{3}-.*\bTLAPS\b.*\bconformance\b/i.test(item.title ?? '')) return null;
  if (item.state === 'branch' && ['published', 'draft'].includes(project?.prMode)) return { why: 'its project sends finished work through a pull request, not a local merge' };
  if (unit.kind === 'branch' && unit.pullsUnknown) return { why: 'the survey could not rule out an open pull request for this proof branch' };
  if (unit.kind !== item.state || unit.readFailed || unit.size?.files !== paths.length) return { why: 'its full proof-only diff was not read at this commit' };
  if (unit.kind === 'branch' && unit.behind !== 0) return { why: 'its proof has not been verified against the current default branch' };
  if (!isProofCoverage(receipt) || item.review.by !== 'change-review' || item.review.kind !== 'state-machine' || item.review.missing) {
    return { why: 'its native review lacks complete criterion, boundary and executable conformance evidence', needsReview: item.review?.by !== 'change-review' || item.review.head !== unit.sha };
  }
  if (unit.sha !== item.review.head) return { why: 'its proof coverage and native ratings are not at this commit', needsReview: true };
  const allowed = new Set([receipt.spec, receipt.spec.replace(/spec\.md$/, 'proof-coverage.json'), ...receipt.tests]);
  for (const spec of receipt.models) {
    allowed.add(spec);
    allowed.add(spec.replace(/\.tla$/, '.cfg'));
    if (!paths.includes(spec) || !models.some(fact => fact.spec === spec && fact.changed && fact.state === 'holds' && fact.formal === true)) return { why: 'its committed model and configuration lack a passing exact-head SANY, TLC and strict TLAPS run' };
  }
  if (!paths.includes(receipt.spec.replace(/spec\.md$/, 'proof-coverage.json')) || !paths.every(path => allowed.has(path))) return { why: 'its change is not confined to the reviewed proof artifacts and conformance tests' };
  return null;
}

const folder = root => join(root, 'work', 'proof-decisions');
const safeName = /^[a-z0-9_-]+$/i;
const wakeName = /^([\w-]+)\.([\w-]+)\.([a-f0-9]{40})$/;

// This is a wake-up, not permission. Only the director surveys and decides; it reads every gate again.
export function wakeProofDecision(root, slug, id, head) {
  if (!safeName.test(slug) || !safeName.test(id) || !/^[a-f0-9]{40}$/.test(head)) return;
  const item = readItems(root, slug).find(entry => entry.id === id);
  if (item?.review?.by !== 'change-review' || item.review.head !== head || !isProofCoverage(item.review.proofCoverage) || !['branch', 'pr'].includes(item.state)) return;
  mkdirSync(folder(root), { recursive: true, mode: 0o700 });
  writeFileSync(join(folder(root), `${slug}.${id}.${head}`), '', { mode: 0o600 });
}

export function takeProofWakes(root) {
  if (!existsSync(folder(root))) return [];
  const wakes = [];
  for (const file of readdirSync(folder(root))) {
    const match = wakeName.exec(file);
    if (!match) continue;
    const [, slug, item, head] = match;
    unlinkSync(join(folder(root), file));
    wakes.push({ slug, item, head });
  }
  return wakes;
}
