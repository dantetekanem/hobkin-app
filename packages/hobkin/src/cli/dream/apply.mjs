import { existsSync, lstatSync, readFileSync, rmSync } from 'node:fs';
import { basename, isAbsolute, join, relative, resolve } from 'node:path';
import { atomicJson } from '../config.mjs';
import { latestAnswersByPrefix } from '../decisions.mjs';
import {
  addMemory,
  changeMemory,
  MEMORY_KINDS,
  memoryNameFrom,
  memorySecretKind,
  readMemories,
  secretKind,
  supersedeMemory,
  undoMemoryChange,
} from '../memories.mjs';
import { writePrivate } from '../reports.mjs';
import { dreamCompilePath, warmPath, writeDreamCompile, writeWarmMemory } from '../routine-memory.mjs';
import { routinesFolder } from '../schedules.mjs';
import { dreamPaths, readDreamState } from './config.mjs';

/**
 * Parses, validates, privacy-checks, applies, journals, and rolls back Deep Dream results.
 *
 * Security & correctness invariants:
 * 1. Grounding: every routine update, memory action, and proposal must cite >=1 real evidenceId from the pass.
 * 2. Privacy firewall:
 *    - Shared pass (`pass === 'shared'`) may never read or modify private memories.
 *    - Private pass (`pass === 'private'`) may NEVER modify shared memories or routine `checks/<id>/*` files;
 *      every memory mutation in the private pass is forced `private: true`.
 * 3. Secret safety: every string is checked with `secretKind` / `memorySecretKind`; secret-like items are dropped.
 * 4. Reversibility: every file and memory change is recorded in `<home>/dreams/<dreamId>.json` so `undoDreamJournal`
 *    can restore the exact pre-dream state safely without clobbering later user edits.
 */

const FENCED = /^```(?:json)?\s*\n([\s\S]*?)\n?```$/i;
const DREAM_ID = /^dream-[a-z0-9-]{4,80}$/;
const ROUTINE_ID = /^[a-z0-9][a-z0-9/_-]{0,119}$/;
const PROPOSAL_KEY = /^[a-z0-9][a-z0-9-]{1,63}$/;
const PROPOSAL_KINDS = new Set(['new-routine', 'improve-routine', 'pause-routine', 'remove-routine', 'standing-rule', 'insight']);
const CONFIDENCES = new Set(['high', 'medium', 'low']);
const MAX_DREAM_COMPILE_CHARS = 2400;
const MAX_WARM_SUMMARY_CHARS = 3000;

/** Extracts one JSON object from model output, tolerating a single markdown code fence. */
export function parseDreamJson(raw) {
  let text = String(raw ?? '').trim();
  if (!text) return null;
  const fenced = FENCED.exec(text);
  if (fenced) text = fenced[1].trim();
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end <= start) return null;
  try {
    const parsed = JSON.parse(text.slice(start, end + 1));
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function hasValidEvidence(ids, validEvidenceIds) {
  if (!Array.isArray(ids) || !ids.length) return false;
  return ids.every(id => typeof id === 'string' && validEvidenceIds.has(id));
}

function readExistingText(path) {
  try {
    const stat = lstatSync(path, { throwIfNoEntry: false });
    if (!stat?.isFile()) return null;
    return readFileSync(path, 'utf8');
  } catch {
    return null;
  }
}

function cleanText(value, limit) {
  if (typeof value !== 'string') return '';
  return value.replace(/\r\n?/g, '\n').trim().slice(0, limit);
}

function slugKey(raw) {
  return String(raw ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60);
}

/**
 * Applies a single Deep Dream pass output (`shared` or `private`) and returns journal entries + validated proposals.
 */
export function applyDreamPass(root, parsed, {
  pass = 'shared',
  validEvidenceIds = new Set(),
  knownRoutineIds = new Set(),
  appliedProposalKeys = null,
  now = Date.now(),
} = {}) {
  const isPrivatePass = pass === 'private';
  const routineFiles = [];
  const memoryChanges = [];
  const proposals = [];
  const compiledRoutines = new Set();
  let rejectedSecrets = 0;
  let rejectedUngrounded = 0;

  if (!parsed || typeof parsed !== 'object') {
    return {
      suggestionCount: 0,
      discoveryLessonId: null,
      routineFiles,
      memoryChanges,
      proposals,
      compiledRoutines: [],
      rejectedSecrets,
      rejectedUngrounded,
    };
  }

  // Free prose cannot attest to a write. Count structured suggestions before validation and deduplication.
  const suggestionCount = Array.isArray(parsed.proposals)
    ? parsed.proposals.filter(item => item && typeof item === 'object' && !Array.isArray(item)).length : 0;
  const discoveryLessonId = !isPrivatePass && typeof parsed.discoveryLessonId === 'string' && /^[a-z0-9][a-z0-9-]{1,63}$/.test(parsed.discoveryLessonId.trim())
    ? parsed.discoveryLessonId.trim()
    : null;

  // 1. Routine compiles & warm summaries — STRICTLY forbidden in Private Pass.
  if (!isPrivatePass && Array.isArray(parsed.routineUpdates)) {
    for (const update of parsed.routineUpdates) {
      if (!update || typeof update !== 'object') continue;
      const id = typeof update.id === 'string' ? update.id.trim() : '';
      if (!ROUTINE_ID.test(id) || (knownRoutineIds.size && !knownRoutineIds.has(id))) continue;
      if (!hasValidEvidence(update.evidenceIds, validEvidenceIds)) {
        rejectedUngrounded += 1;
        continue;
      }
      const dreamCompile = cleanText(update.dreamCompile, MAX_DREAM_COMPILE_CHARS);
      if (dreamCompile) {
        if (secretKind(dreamCompile)) {
          rejectedSecrets += 1;
        } else {
          try {
            const wrote = writeDreamCompile(root, id, { text: dreamCompile, meta: { source: 'deep-dream' }, now, onlyIfChanged: true });
            if (wrote.before !== wrote.after) {
              routineFiles.push({ routineId: id, file: 'dream.md', path: dreamCompilePath(root, id), before: wrote.before, after: wrote.after });
              compiledRoutines.add(id);
            }
          } catch {
            // Secret or size refusal safely skips this write.
          }
        }
      }
      const warmSummary = cleanText(update.warmSummary, MAX_WARM_SUMMARY_CHARS);
      if (warmSummary) {
        if (secretKind(warmSummary)) {
          rejectedSecrets += 1;
        } else {
          try {
            const wrote = writeWarmMemory(root, id, { text: warmSummary, meta: { source: 'deep-dream' }, now, onlyIfChanged: true });
            if (wrote.before !== wrote.after) {
              routineFiles.push({ routineId: id, file: 'warm.md', path: warmPath(root, id), before: wrote.before, after: wrote.after });
              compiledRoutines.add(id);
            }
          } catch {
            // Secret or size refusal safely skips this write.
          }
        }
      }
    }
  }

  // 2. Memory consolidation actions — strictly partitioned by pass privacy.
  if (Array.isArray(parsed.memoryActions)) {
    const allMemories = new Map(readMemories(root, { private: true, now }).memories.map(m => [m.name, m]));
    const actor = {
      by: { kind: 'dream' },
      source: { kind: 'dream', from: isPrivatePass ? 'Deep dream (private)' : 'Deep dream' },
      now,
      seesPrivate: isPrivatePass,
    };

    for (const item of parsed.memoryActions) {
      if (!item || typeof item !== 'object') continue;
      if (!hasValidEvidence(item.evidenceIds, validEvidenceIds)) {
        rejectedUngrounded += 1;
        continue;
      }
      const action = item.action;
      if (!['add', 'change', 'supersede'].includes(action)) continue;

      if (action === 'add') {
        const kind = MEMORY_KINDS.includes(item.kind) ? item.kind : null;
        const description = cleanText(item.description, 150).replace(/\n+/g, ' ');
        const text = cleanText(item.text, 1200);
        if (!kind || !description) continue;
        if (memorySecretKind({ name: item.name, description, text })) {
          rejectedSecrets += 1;
          continue;
        }
        const name = typeof item.name === 'string' && /^[a-z0-9][a-z0-9-]{1,59}$/.test(item.name) && !allMemories.has(item.name)
          ? item.name
          : memoryNameFrom(root, description);
        try {
          const saved = addMemory(root, {
            name,
            kind,
            description,
            text,
            ...(typeof item.until === 'string' ? { until: item.until } : {}),
            private: isPrivatePass,
          }, actor);
          allMemories.set(saved.memory.name, saved.memory);
          memoryChanges.push({ changeId: saved.change, name: saved.memory.name, action: 'add', private: isPrivatePass });
        } catch {
          // Near-duplicate, secret refusal, or cap refusal safely skips this item.
        }
        continue;
      }

      const name = typeof item.name === 'string' ? item.name.trim() : '';
      const existing = allMemories.get(name);
      if (!existing) continue;
      // Enforce strict privacy partition: shared pass cannot touch private memories; private pass only touches private.
      if (isPrivatePass ? existing.private !== true : existing.private === true) continue;

      if (action === 'change') {
        const patch = {};
        if (typeof item.description === 'string' && item.description.trim()) patch.description = cleanText(item.description, 150).replace(/\n+/g, ' ');
        if (typeof item.text === 'string' && item.text.trim()) patch.text = cleanText(item.text, 1200);
        if (MEMORY_KINDS.includes(item.kind)) patch.kind = item.kind;
        if (item.until === null || typeof item.until === 'string') patch.until = item.until;
        if (!Object.keys(patch).length) continue;
        if (memorySecretKind({ name, description: patch.description ?? existing.description, text: patch.text ?? existing.text })) {
          rejectedSecrets += 1;
          continue;
        }
        try {
          const saved = changeMemory(root, name, patch, { ...actor, version: existing.version });
          allMemories.set(name, saved.memory);
          memoryChanges.push({ changeId: saved.change, name, action: 'change', private: Boolean(existing.private) });
        } catch {
          // Stale version or validation refusal safely skips.
        }
        continue;
      }

      if (action === 'supersede') {
        const supersededBy = typeof item.supersededBy === 'string' ? item.supersededBy.trim() : '';
        const replacement = allMemories.get(supersededBy);
        if (!replacement || supersededBy === name) continue;
        // Private memory cannot be pointed to from a shared memory!
        if (!isPrivatePass && replacement.private === true) continue;
        const reason = cleanText(item.reason, 220).replace(/\n+/g, ' ');
        if (reason && secretKind(reason)) {
          rejectedSecrets += 1;
          continue;
        }
        try {
          const saved = supersedeMemory(root, name, { supersededBy, reason }, { ...actor, version: existing.version });
          allMemories.set(name, saved.memory);
          memoryChanges.push({ changeId: saved.change, name, action: 'supersede', supersededBy, private: Boolean(existing.private) });
        } catch {
          // Safely skip on refusal.
        }
      }
    }
  }

  // 3. Routine/system proposals (safe local ones may auto-apply; outward/destructive ones route to approval).
  if (Array.isArray(parsed.proposals) && parsed.proposals.length) {
    const seenKeys = new Set();
    const previousAnswers = latestAnswersByPrefix(root, 'dream:');
    const alreadyApplied = appliedProposalKeys instanceof Set
      ? appliedProposalKeys
      : new Set(readDreamState(root).appliedProposalKeys ?? []);
    for (const item of parsed.proposals) {
      if (!item || typeof item !== 'object') continue;
      if (!hasValidEvidence(item.evidenceIds, validEvidenceIds)) {
        rejectedUngrounded += 1;
        continue;
      }
      // Attention statistics may inform a lesson, but cannot justify a question.
      if (item.evidenceIds.every(id => id.startsWith('att:'))) continue;
      const kind = PROPOSAL_KINDS.has(item.kind) ? item.kind : 'insight';
      const title = cleanText(item.title, 90).replace(/\n+/g, ' ');
      const detail = cleanText(item.detail, 700);
      const why = cleanText(item.why, 240).replace(/\n+/g, ' ');
      if (!title || !detail) continue;
      if (secretKind(`${title}\n${detail}\n${why}`)) {
        rejectedSecrets += 1;
        continue;
      }
      const key = PROPOSAL_KEY.test(item.key ?? '') ? item.key : slugKey(`${kind}-${item.routineId ?? ''}-${title}`);
      if (!key || seenKeys.has(key) || alreadyApplied.has(key)) continue;
      const previous = previousAnswers.get(`dream:${key}`);
      if (previous?.answer === 'drop' || previous?.answer === 'done') continue;
      seenKeys.add(key);
      const routineId = typeof item.routineId === 'string' && ROUTINE_ID.test(item.routineId.trim()) ? item.routineId.trim() : null;
      proposals.push({
        key,
        kind,
        ...(routineId ? { routineId } : {}),
        title,
        detail,
        why: why || 'Suggested from recent patterns in reports and telemetry.',
        recommended: item.recommended === 'no' ? 'no' : 'yes',
        reversible: item.reversible !== false,
        requiresApproval: item.requiresApproval === true || item.outward === true,
        confidence: CONFIDENCES.has(item.confidence) ? item.confidence : 'medium',
        evidenceIds: [...new Set(item.evidenceIds)],
        private: isPrivatePass,
      });
    }
  }

  return {
    suggestionCount,
    discoveryLessonId,
    routineFiles,
    memoryChanges,
    proposals,
    compiledRoutines: [...compiledRoutines],
    rejectedSecrets,
    rejectedUngrounded,
  };
}

export function saveDreamJournal(root, journal) {
  if (!DREAM_ID.test(journal?.id ?? '')) throw Error('Invalid dream journal id.');
  const { journal: pathFor } = dreamPaths(root);
  atomicJson(pathFor(journal.id), journal);
  return pathFor(journal.id);
}

export function readDreamJournal(root, dreamId) {
  if (!DREAM_ID.test(dreamId ?? '')) return null;
  const file = dreamPaths(root).journal(dreamId);
  try {
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 2 * 1024 * 1024) return null;
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}

/**
 * Reverses a dream journal's routine compile writes and memory mutations without overwriting newer user edits.
 */
export function undoDreamJournal(root, dreamId, { now = Date.now() } = {}) {
  const journal = readDreamJournal(root, dreamId);
  if (!journal) throw Error(`No dream journal found for "${dreamId}".`);
  if (journal.undoneAt) throw Error(`Dream "${dreamId}" was already undone.`);

  let restoredRoutines = 0;
  let undoneMemories = 0;
  const skipped = [];

  // Undo memory changes in reverse chronological order.
  const memoryChanges = Array.isArray(journal.memoryChanges) ? [...journal.memoryChanges].reverse() : [];
  for (const entry of memoryChanges) {
    try {
      undoMemoryChange(root, entry.changeId, { by: { kind: 'user' }, now });
      undoneMemories += 1;
    } catch (error) {
      skipped.push(`memory ${entry.name}: ${error?.message ?? 'changed since'}`);
    }
  }

  // Restore routine memory files in reverse order only if unchanged since dream wrote them.
  const routineFiles = Array.isArray(journal.routineFiles) ? [...journal.routineFiles].reverse() : [];
  for (const entry of routineFiles) {
    if (!entry?.routineId || !['dream.md', 'warm.md'].includes(entry.file)) continue;
    const target = entry.file === 'dream.md' ? dreamCompilePath(root, entry.routineId) : warmPath(root, entry.routineId);
    const current = readExistingText(target);
    if (current !== entry.after) {
      skipped.push(`${entry.routineId}/${entry.file}: modified since dream`);
      continue;
    }
    if (entry.before === null) {
      if (existsSync(target)) rmSync(target, { force: true });
    } else {
      writePrivate(target, entry.before);
    }
    restoredRoutines += 1;
  }

  // Restore auto-applied routine definition edits only if unchanged since dream wrote them.
  const routinesBase = resolve(routinesFolder(root));
  const routineDefinitionFiles = Array.isArray(journal.routineDefinitionFiles) ? [...journal.routineDefinitionFiles].reverse() : [];
  for (const entry of routineDefinitionFiles) {
    if (typeof entry?.path !== 'string' || typeof entry?.before !== 'string' || typeof entry?.after !== 'string') continue;
    const target = resolve(entry.path);
    const rel = relative(routinesBase, target);
    if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
    const current = readExistingText(target);
    if (current !== entry.after) {
      skipped.push(`${entry.routineId ?? basename(target)} definition: modified since dream`);
      continue;
    }
    writePrivate(target, entry.before);
    restoredRoutines += 1;
  }

  // Restore non-outward standing-rules.json changes only if unchanged since dream wrote them.
  let restoredStandingRules = false;
  const standing = journal.standingRulesChange;
  if (standing && typeof standing.path === 'string' && typeof standing.after === 'string') {
    const expected = resolve(join(root, 'runtime', 'standing-rules.json'));
    if (resolve(standing.path) === expected) {
      const current = readExistingText(expected);
      if (current !== standing.after) {
        skipped.push('standing-rules.json: modified since dream');
      } else if (standing.before === null) {
        if (existsSync(expected)) rmSync(expected, { force: true });
        restoredStandingRules = true;
      } else if (typeof standing.before === 'string') {
        writePrivate(expected, standing.before);
        restoredStandingRules = true;
      }
    }
  }

  const updated = {
    ...journal,
    undoneAt: new Date(now).toISOString(),
    undoSummary: { restoredRoutines, undoneMemories, restoredStandingRules, skipped },
  };
  saveDreamJournal(root, updated);
  return {
    ok: true,
    dreamId,
    restoredRoutines,
    undoneMemories,
    skipped,
    message: `Undid dream ${dreamId}: restored ${restoredRoutines} routine file(s)${restoredStandingRules ? ', restored standing rules' : ''} and reversed ${undoneMemories} memory change(s).${skipped.length ? ` Skipped ${skipped.length} item(s) edited since.` : ''}`,
  };
}
