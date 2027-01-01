import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { secretKind } from '../memories.mjs';
import { writePrivate } from '../reports.mjs';
import { cadences, parseSchedule, routinesFolder } from '../schedules.mjs';
import { parseDreamJson } from './apply.mjs';
import { isPrivateCategory } from './gather.mjs';

/**
 * Fail-closed Auto-Apply engine for Hobkin Dreaming.
 *
 * Security & reversibility invariants:
 * 1. Only safe, reversible, non-private, medium/high-confidence proposals of allowed kinds
 *    (`improve-routine`, `standing-rule`, `insight`) without outward/destructive intent may auto-apply.
 * 2. Outward, destructive, irreversible, guarded, low-confidence, private-pass, or routine-lifecycle
 *    (`pause-routine`, `remove-routine`, `new-routine`) proposals ALWAYS require user approval.
 * 3. Pre/post boundary snapshots guarantee that the tool-enabled `dream-apply` pass can NEVER:
 *    - modify `AGENTS.md`, private-category routines, or `memories/private/`,
 *    - delete existing routines or silently create new ones,
 *    - flip a routine's `enabled` state, rename its `id`, change its `confirm` gate, or expand `browserOrigins`,
 *    - write invalid routine syntax or secret-like strings, or
 *    - add, alter, or remove `kind: "outward"` entries in `runtime/standing-rules.json`.
 *    Any boundary violation is reverted immediately and recorded.
 * 4. Every valid change to shared routine `.md` files and non-outward `standing-rules.json` is returned
 *    with exact `before`/`after` snapshots for safe one-click Undo.
 */

export const AUTO_APPLY_KINDS = Object.freeze(['improve-routine', 'standing-rule', 'insight']);
export const APPLY_TIME_LIMIT_MS = 300000;

const MAX_SNAPSHOT_BYTES = 256 * 1024;
const MAX_SUMMARY_CHARS = 220;
const RESULT_STATUSES = new Set(['applied', 'skipped', 'needs_approval', 'failed']);

const SENTENCE_SPLIT = /[.!?\n;]+/;
const CLAUSE_BREAK = /[,:\u2014–—]|\b(?:instead|but|rather|then)\b/i;
const NEGATION = /\b(?:don['’]?t|do not|never|without|not|no|avoid|prevent|forbid|refuse|leave|preserve)\b/i;

const OUTWARD_OR_DESTRUCTIVE_PATTERNS = [
  // External messages, emails, posts, applications, registrations
  /\b(?:send|sending|forward|forwarding|reply\s+to|email|emailing|mail|mailing|post|posting|tweet|tweeting|submit|submitting|register\s+for)\s+(?:an?\s+|the\s+|this\s+|that\s+|out\s+)?(?:[\w-]+\s+)?(?:email|message|reply|letter|outreach|application|form|talk|cfp|submission|order|payment|proposal|comment|update|post|notice\s+to|alert\s+to)\b/i,
  /\b(?:apply|applying)\s+(?:to|for)\s+(?:the\s+|this\s+|a\s+|an\s+)?(?:[\w-]+\s+)?(?:role|job|position|posting)\b/i,
  // Spending money, financial transfers, cancelling paid accounts/plans
  /\b(?:pay|paying|purchase|purchasing|buy|buying|checkout|subscribe|spend\s+\$?\d|wire\s+\$?\d|transfer\s+\$?\d|cancel\s+(?:the\s+|my\s+|this\s+)?(?:subscription|plan|insurance|policy|account))\b/i,
  // Remote git push, production deploy, PR merge, public release/publish
  /\b(?:git\s+push|push(?:ing)?\s+(?:the\s+|this\s+|your\s+|[\w./-]+\s+)?to\s+(?:origin|main|remote|github)|deploy(?:ing)?\s+(?:[\w-]+\s+){0,2}to\s+(?:prod|production|live|server)|merge(?:ing)?\s+(?:the\s+|this\s+)?(?:pr|pull\s+request)\b|publish(?:ing)?\s+(?:an?\s+|the\s+)?(?:release|package|site|article|post|npm|bun))\b/i,
  // Destructive deletion of user data, files, branches, reports, or routines
  /\b(?:delete|deleting|remove|removing|purge|purging|wipe|wiping|trash|trashing|drop|dropping)\s+(?:all\s+|old\s+|the\s+|existing\s+|user\s+)?(?:files?|reports?|data|branches?|routines?|emails?|messages?|memories?|records?|databases?|tables?)\b/i,
  // Calendar mutations that commit or alter user time
  /\b(?:create|book|booking|schedule|scheduling|reschedule|rescheduling|cancel|cancelling|decline|accept|delete)\s+(?:an?\s+|the\s+)?(?:calendar\s+)?(?:event|meeting|appointment|booking|invite)\b/i,
  // Expanding outward permissions or weakening safety/approval guards
  /\b(?:allow\s+outward|grant\s+(?:blanket|outward|auto(?:matic)?)\s+(?:permission|approval|access)|auto-?approve\s+(?:outward|deploys?|pushes?|merges?|sends?)|disable\s+(?:outward|safety|approval|security)\s+guard)\b/i,
];

function clauseMatchesOutward(sentence) {
  for (const pattern of OUTWARD_OR_DESTRUCTIVE_PATTERNS) {
    const match = pattern.exec(sentence);
    if (!match) continue;
    const before = sentence.slice(Math.max(0, match.index - 64), match.index);
    const localSegment = before.split(CLAUSE_BREAK).at(-1) ?? '';
    if (!NEGATION.test(localSegment)) return true;
  }
  return false;
}

/**
 * True when a proposal carries outward, destructive, irreversible, private, low-confidence,
 * non-recommended, or explicit approval-required signals.
 */
export function hasOutwardOrDestructiveIntent(proposal) {
  if (!proposal || typeof proposal !== 'object') return true;
  if (proposal.requiresApproval === true || proposal.outward === true) return true;
  if (proposal.reversible === false) return true;
  if (proposal.private === true) return true;
  if (proposal.recommended === 'no') return true;
  if (proposal.confidence === 'low') return true;
  if (!AUTO_APPLY_KINDS.includes(proposal.kind)) return true;

  const text = [proposal.title, proposal.detail, proposal.why]
    .filter(value => typeof value === 'string' && value.trim())
    .join('\n');
  for (const sentence of text.split(SENTENCE_SPLIT)) {
    const trimmed = sentence.trim();
    if (trimmed && clauseMatchesOutward(trimmed)) return true;
  }
  return false;
}

/** True when Dreaming may execute this proposal automatically without asking the user first. */
export function canAutoApplyProposal(proposal, { settings, privateRoutineIds = new Set() } = {}) {
  if (settings?.autoApply === false) return false;
  if (hasOutwardOrDestructiveIntent(proposal)) return false;
  if (proposal.routineId && privateRoutineIds.has(proposal.routineId)) return false;
  return true;
}

/** Splits validated proposals into those safe to auto-apply vs those requiring user approval. */
export function partitionDreamProposals(proposals, { settings, privateRoutineIds = new Set() } = {}) {
  const autoApply = [];
  const askUser = [];
  for (const proposal of Array.isArray(proposals) ? proposals : []) {
    if (canAutoApplyProposal(proposal, { settings, privateRoutineIds })) autoApply.push(proposal);
    else askUser.push(proposal);
  }
  return { autoApply, askUser };
}

function readRegularText(file, maxBytes = MAX_SNAPSHOT_BYTES) {
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > maxBytes) return null;
    return readFileSync(file, 'utf8');
  } catch {
    return null;
  }
}

function scanRoutineFiles(home) {
  const files = new Map();
  const base = routinesFolder(home);
  for (const cadence of cadences) {
    const dir = join(base, cadence);
    let entries;
    try {
      if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) continue;
      entries = readdirSync(dir).sort();
    } catch {
      continue;
    }
    for (const name of entries) {
      if (!name.endsWith('.md') || name === 'README.md') continue;
      const path = join(dir, name);
      const content = readRegularText(path, 65536);
      if (content === null) continue;
      let parsed = null;
      try {
        parsed = parseSchedule(content, cadence, path);
      } catch {
        parsed = null;
      }
      files.set(path, {
        path,
        cadence,
        content,
        routineId: parsed?.id ?? null,
        enabled: parsed?.enabled ?? null,
        browserOrigins: parsed?.browserOrigins ?? null,
        confirm: parsed?.confirm ?? null,
        isPrivate: !parsed || isPrivateCategory(parsed.category),
      });
    }
  }
  return files;
}

function scanPrivateMemories(home) {
  const files = new Map();
  const dir = join(home, 'memories', 'private');
  try {
    if (!lstatSync(dir, { throwIfNoEntry: false })?.isDirectory()) return files;
    for (const name of readdirSync(dir).sort()) {
      const path = join(dir, name);
      const content = readRegularText(path);
      if (content !== null) files.set(path, content);
    }
  } catch {
    // Missing private directory is fine.
  }
  return files;
}

function outwardRulesSignature(rawText) {
  if (rawText === null) return '[]';
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.version !== 1 || !Array.isArray(parsed.rules)) return null;
    const outward = parsed.rules.filter(rule => rule?.kind === 'outward');
    return JSON.stringify(outward);
  } catch {
    return null;
  }
}

function validStandingRulesText(rawText) {
  if (typeof rawText !== 'string' || secretKind(rawText)) return false;
  try {
    const parsed = JSON.parse(rawText);
    if (parsed?.version !== 1 || !Array.isArray(parsed.rules)) return false;
    return parsed.rules.every(rule => rule && typeof rule === 'object' && !Array.isArray(rule)
      && typeof rule.id === 'string' && typeof rule.savedAt === 'string'
      && ['answer', 'outward'].includes(rule.kind));
  } catch {
    return false;
  }
}

/** Captures pre-pass snapshots of Hobkin-managed files for boundary enforcement and rollback. */
export function snapshotAutoApplyBoundaries(home) {
  const standingRulesPath = join(home, 'runtime', 'standing-rules.json');
  const agentsPath = join(home, 'AGENTS.md');
  return {
    home: resolve(home),
    routines: scanRoutineFiles(home),
    standingRulesPath,
    standingRules: readRegularText(standingRulesPath),
    agentsPath,
    agentsMd: readRegularText(agentsPath),
    privateMemories: scanPrivateMemories(home),
  };
}

function restoreTextOrRemove(path, before) {
  if (before === null) {
    if (existsSync(path)) rmSync(path, { force: true });
  } else {
    writePrivate(path, before);
  }
}

/**
 * Reconciles post-pass filesystem state against the pre-pass boundary snapshot.
 * When `revertAll` is true (e.g. failed/aborted pass), restores all Hobkin-managed snapshots atomically.
 * Otherwise enforces all security/privacy/syntax boundaries and returns journaled rollback diffs.
 */
export function reconcileAutoApplySnapshot(home, before, { revertAll = false } = {}) {
  const routineDefinitionFiles = [];
  let standingRulesChange = null;
  const boundaryReverts = [];

  // 1. AGENTS.md must never be modified by Dream auto-apply.
  const afterAgents = readRegularText(before.agentsPath);
  if (afterAgents !== before.agentsMd) {
    restoreTextOrRemove(before.agentsPath, before.agentsMd);
    if (!revertAll) boundaryReverts.push('AGENTS.md: reverted unauthorized edit');
  }

  // 2. Private memories must never be modified, created, or deleted by shared Dream auto-apply.
  const afterPrivate = scanPrivateMemories(home);
  for (const [path, prev] of before.privateMemories) {
    if (afterPrivate.get(path) !== prev) {
      writePrivate(path, prev);
      if (!revertAll) boundaryReverts.push(`memories/private: reverted edit to ${relative(before.home, path)}`);
    }
  }
  for (const path of afterPrivate.keys()) {
    if (!before.privateMemories.has(path)) {
      rmSync(path, { force: true });
      if (!revertAll) boundaryReverts.push(`memories/private: removed unauthorized file ${relative(before.home, path)}`);
    }
  }

  // 3. Routine files under <home>/routines/<cadence>/*.md
  const afterRoutines = scanRoutineFiles(home);
  for (const [path, prev] of before.routines) {
    const next = afterRoutines.get(path);
    if (!next) {
      // Unauthorized deletion (or made unreadable/oversized/symlink).
      writePrivate(path, prev.content);
      if (!revertAll) boundaryReverts.push(`${prev.routineId ?? relative(before.home, path)}: restored deleted routine`);
      continue;
    }
    if (next.content === prev.content) continue;
    if (revertAll) {
      writePrivate(path, prev.content);
      continue;
    }
    if (prev.isPrivate) {
      writePrivate(path, prev.content);
      boundaryReverts.push(`${prev.routineId ?? relative(before.home, path)}: reverted private routine edit`);
      continue;
    }
    if (secretKind(next.content)) {
      writePrivate(path, prev.content);
      boundaryReverts.push(`${prev.routineId}: reverted secret-bearing routine edit`);
      continue;
    }
    let parsedNext = null;
    try {
      parsedNext = parseSchedule(next.content, prev.cadence, path);
    } catch {
      parsedNext = null;
    }
    const invariantBroken = !parsedNext
      || parsedNext.id !== prev.routineId
      || parsedNext.enabled !== prev.enabled
      || isPrivateCategory(parsedNext.category)
      || JSON.stringify(parsedNext.browserOrigins ?? null) !== JSON.stringify(prev.browserOrigins ?? null)
      || JSON.stringify(parsedNext.confirm ?? null) !== JSON.stringify(prev.confirm ?? null);
    if (invariantBroken) {
      writePrivate(path, prev.content);
      boundaryReverts.push(`${prev.routineId}: reverted invalid or boundary-violating routine edit`);
      continue;
    }
    routineDefinitionFiles.push({
      routineId: prev.routineId,
      path,
      before: prev.content,
      after: next.content,
    });
  }
  for (const path of afterRoutines.keys()) {
    if (!before.routines.has(path)) {
      rmSync(path, { force: true });
      if (!revertAll) boundaryReverts.push(`routines: removed unauthorized new routine ${relative(before.home, path)}`);
    }
  }

  // 4. runtime/standing-rules.json — never allow adding/changing/removing `outward` rules.
  const afterStanding = readRegularText(before.standingRulesPath);
  if (afterStanding !== before.standingRules) {
    if (revertAll) {
      restoreTextOrRemove(before.standingRulesPath, before.standingRules);
    } else {
      const beforeOutward = outwardRulesSignature(before.standingRules);
      const afterOutward = outwardRulesSignature(afterStanding);
      if (afterStanding === null || beforeOutward === null || afterOutward === null || beforeOutward !== afterOutward || !validStandingRulesText(afterStanding)) {
        restoreTextOrRemove(before.standingRulesPath, before.standingRules);
        boundaryReverts.push('standing-rules.json: reverted invalid or outward-rule edit');
      } else {
        standingRulesChange = {
          path: before.standingRulesPath,
          before: before.standingRules,
          after: afterStanding,
        };
      }
    }
  }

  return { routineDefinitionFiles, standingRulesChange, boundaryReverts };
}

function cleanSummary(value) {
  if (typeof value !== 'string') return '';
  const cleaned = value.replace(/\s+/g, ' ').trim().slice(0, MAX_SUMMARY_CHARS);
  return secretKind(cleaned) ? '' : cleaned;
}

/** Parses and validates the JSON report returned by `dream-apply` against the exact input proposals. */
export function parseDreamApplyResults(raw, proposals) {
  const byKey = new Map(proposals.map(proposal => [proposal.key, proposal]));
  const applied = [];
  const skipped = [];
  const needsApproval = [];
  const failed = [];
  const parsed = parseDreamJson(raw);
  const rows = Array.isArray(parsed?.results) ? parsed.results : [];
  const seen = new Set();

  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    const key = typeof row.key === 'string' ? row.key.trim() : '';
    if (!byKey.has(key) || seen.has(key)) continue;
    const status = RESULT_STATUSES.has(row.status) ? row.status : 'failed';
    seen.add(key);
    const proposal = byKey.get(key);
    const summary = cleanSummary(row.summary);
    const entry = {
      key,
      kind: proposal.kind,
      ...(proposal.routineId ? { routineId: proposal.routineId } : {}),
      title: proposal.title,
      status,
      summary: summary || (status === 'applied' ? 'Applied automatically.' : status === 'skipped' ? 'Already in place.' : status === 'needs_approval' ? 'Requires user approval.' : 'Could not be applied automatically.'),
    };
    if (status === 'applied') applied.push(entry);
    else if (status === 'skipped') skipped.push(entry);
    else if (status === 'needs_approval') needsApproval.push({ proposal, entry });
    else failed.push(entry);
  }

  for (const proposal of proposals) {
    if (seen.has(proposal.key)) continue;
    failed.push({
      key: proposal.key,
      kind: proposal.kind,
      ...(proposal.routineId ? { routineId: proposal.routineId } : {}),
      title: proposal.title,
      status: 'failed',
      summary: 'No verified auto-apply outcome was reported.',
    });
  }

  return { applied, skipped, needsApproval, failed, parsedOk: Array.isArray(parsed?.results) };
}

/**
 * Runs a bounded, local, tool-enabled `dream-apply` Pi pass for safe proposals, enforcing
 * pre/post filesystem boundary invariants and capturing rollback diffs.
 */
export async function runDreamAutoApply(home, app, {
  proposals,
  binding,
  dreamId,
  signal,
  now = Date.now,
  timeoutMs = APPLY_TIME_LIMIT_MS,
  emitActivity = () => {},
} = {}) {
  if (!Array.isArray(proposals) || !proposals.length) {
    return {
      applied: [],
      skipped: [],
      needsApproval: [],
      failed: [],
      routineDefinitionFiles: [],
      standingRulesChange: null,
      boundaryReverts: [],
      error: null,
      cost: null,
    };
  }

  const before = snapshotAutoApplyBoundaries(home);
  const routinePathById = new Map();
  for (const entry of before.routines.values()) {
    if (!entry.isPrivate && entry.routineId) routinePathById.set(entry.routineId, entry.path);
  }

  const stepId = `${dreamId}:apply`;
  const startedAt = typeof now === 'function' ? now() : Date.now();
  emitActivity({
    type: 'tool_execution_start',
    toolCallId: stepId,
    toolName: 'dream_apply',
    args: { proposals: proposals.length, tier: binding.tier, model: binding.model },
  });

  const payload = {
    dreamId,
    home: before.home,
    proposals: proposals.map(proposal => ({
      key: proposal.key,
      kind: proposal.kind,
      routineId: proposal.routineId ?? null,
      routinePath: proposal.routineId ? (routinePathById.get(proposal.routineId) ?? null) : null,
      title: proposal.title,
      detail: proposal.detail,
      why: proposal.why,
      confidence: proposal.confidence,
      evidenceIds: proposal.evidenceIds,
    })),
  };

  let answer;
  try {
    const jobs = join(home, 'jobs');
    mkdirSync(jobs, { recursive: true, mode: 0o700 });
    const id = randomUUID();
    const limit = AbortSignal.timeout(timeoutMs);
    answer = await app.runner.runHarness({
      ...binding,
      id,
      harness: 'pi',
      purpose: 'dream-apply',
      cwd: home,
      prompt: JSON.stringify(payload),
      sessionFile: join(jobs, `${id}.jsonl`),
      signal: signal ? AbortSignal.any([signal, limit]) : limit,
    });
  } catch (error) {
    reconcileAutoApplySnapshot(home, before, { revertAll: true });
    const message = String(error?.message ?? error);
    emitActivity({
      type: 'tool_execution_end',
      toolCallId: stepId,
      toolName: 'dream_apply',
      isError: true,
      result: { content: [{ type: 'text', text: message }] },
    });
    return {
      applied: [],
      skipped: [],
      needsApproval: [],
      failed: proposals.map(proposal => ({
        key: proposal.key,
        kind: proposal.kind,
        ...(proposal.routineId ? { routineId: proposal.routineId } : {}),
        title: proposal.title,
        status: 'failed',
        summary: 'Auto-apply pass did not complete.',
      })),
      routineDefinitionFiles: [],
      standingRulesChange: null,
      boundaryReverts: [],
      error: message,
      cost: null,
    };
  }

  if (answer?.status !== 'completed') {
    reconcileAutoApplySnapshot(home, before, { revertAll: true });
    const message = String(answer?.error ?? 'Dream auto-apply pass did not complete.');
    emitActivity({
      type: 'tool_execution_end',
      toolCallId: stepId,
      toolName: 'dream_apply',
      isError: true,
      result: { content: [{ type: 'text', text: message }] },
    });
    return {
      applied: [],
      skipped: [],
      needsApproval: [],
      failed: proposals.map(proposal => ({
        key: proposal.key,
        kind: proposal.kind,
        ...(proposal.routineId ? { routineId: proposal.routineId } : {}),
        title: proposal.title,
        status: 'failed',
        summary: 'Auto-apply pass did not complete.',
      })),
      routineDefinitionFiles: [],
      standingRulesChange: null,
      boundaryReverts: [],
      error: message,
      cost: answer?.cost ?? null,
    };
  }

  const parsed = parseDreamApplyResults(answer.text, proposals);
  const reconciled = reconcileAutoApplySnapshot(home, before, { revertAll: !parsed.parsedOk });
  const elapsedSec = Math.max(1, Math.round(((typeof now === 'function' ? now() : Date.now()) - startedAt) / 1000));
  const summaryParts = [];
  if (parsed.applied.length) summaryParts.push(`${parsed.applied.length} auto-applied`);
  if (parsed.skipped.length) summaryParts.push(`${parsed.skipped.length} already in place`);
  if (parsed.needsApproval.length) summaryParts.push(`${parsed.needsApproval.length} escalated for approval`);
  if (parsed.failed.length) summaryParts.push(`${parsed.failed.length} not applied`);
  emitActivity({
    type: 'tool_execution_end',
    toolCallId: stepId,
    toolName: 'dream_apply',
    isError: !parsed.parsedOk,
    result: { content: [{ type: 'text', text: `${summaryParts.join(', ') || 'no actions'} (${elapsedSec}s).` }] },
  });

  return {
    applied: parsed.applied,
    skipped: parsed.skipped,
    needsApproval: parsed.needsApproval,
    failed: parsed.failed,
    routineDefinitionFiles: reconciled.routineDefinitionFiles,
    standingRulesChange: reconciled.standingRulesChange,
    boundaryReverts: reconciled.boundaryReverts,
    error: parsed.parsedOk ? null : 'Dream auto-apply returned invalid JSON.',
    cost: answer?.cost ?? null,
  };
}
