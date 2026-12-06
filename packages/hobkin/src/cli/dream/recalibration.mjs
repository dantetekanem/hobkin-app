import { lstatSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileActionItem, openDecisions } from '../decisions.mjs';
import { learnQuietHours, userDay } from '../desk.mjs';
import { readEvents } from '../events.mjs';
import { secretKind } from '../memories.mjs';
import { isPresent } from '../pending.mjs';
import { writePrivate } from '../reports.mjs';
import { dreamPaths, readDreamSettings, readDreamState, writeDreamState } from './config.mjs';

/**
 * Friction-minimizing Decision Router and Quiet-Hours-Safe Morning Recalibration handoff.
 *
 * Routing contract:
 * - 0 proposals → silent (no action items, no durable hobkin; caller posts 1 quiet Chat summary).
 * - 1..(threshold - 1) proposals (or recalibration disabled) → file standard Action Item cards.
 * - >= threshold proposals (with recalibration enabled) → write `<home>/dreams/recalibration-<day>.md`
 *   and stage `pendingRecalibration` in `runtime/dream.json`.
 *
 * Quiet-hours safety:
 * - Overnight scheduled dreams NEVER spawn a durable hobkin during quiet hours (neither learned quiet hours
 *   nor configured `ui-settings.json` `soundQuietHours`).
 * - Once morning arrives (outside quiet hours) or on explicit manual run, `deliverPendingRecalibration`
 *   spawns (or deduplicates into an already-open) recalibration durable hobkin with `origin: 'dream'`
 *   so notifications arrive softly (`reach: 'soft'`).
 */

const DAY_MS = 86400000;
const CLOCK = /^([01]\d|2[0-3]):([0-5]\d)$/;

function clockMinutes(value) {
  const match = CLOCK.exec(String(value ?? ''));
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Reads optional `soundQuietHours` from `<home>/ui-settings.json` so recalibration respects user quiet hours. */
export function readConfiguredQuietHours(root) {
  try {
    const file = join(root, 'ui-settings.json');
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || stat.size > 65536) return null;
    const raw = JSON.parse(readFileSync(file, 'utf8'));
    const qh = raw?.soundQuietHours;
    if (!qh || qh.enabled !== true) return null;
    const start = clockMinutes(qh.start);
    const end = clockMinutes(qh.end);
    if (start === null || end === null || start === end) return null;
    return { start, end };
  } catch {
    return null;
  }
}

export function inClockWindow(now, { start, end }) {
  const date = new Date(now);
  const minute = date.getHours() * 60 + date.getMinutes();
  if (start < end) return minute >= start && minute < end;
  return minute >= start || minute < end;
}

/**
 * True when `now` falls in either the user's configured Settings quiet hours or Hobkin's learned quiet hours.
 */
export function isInQuietWindow(root, now = Date.now()) {
  const configured = readConfiguredQuietHours(root);
  if (configured && inClockWindow(now, configured)) return true;
  try {
    const events = readEvents(root, { since: now - 14 * DAY_MS });
    const learned = learnQuietHours(events, { now, days: 14 });
    if (learned.enough && learned.hours.includes(new Date(now).getHours())) return true;
  } catch {
    // No presence events yet.
  }
  return false;
}

function formatRecalibrationBrief(day, { dreamId, summary, proposals }) {
  const lines = [
    `# Morning Recalibration — ${day}`,
    '',
    summary || `Overnight dreaming surfaced ${proposals.length} proposals that benefit from a quick conversation before changing routines or rules.`,
    '',
    `Dream journal: \`${dreamId}\``,
    '',
    '## Proposals to review',
    '',
  ];
  for (const [index, proposal] of proposals.entries()) {
    lines.push(`### ${index + 1}. ${proposal.title}`);
    lines.push(`- **Type:** ${proposal.kind}${proposal.routineId ? ` · Routine \`${proposal.routineId}\`` : ''}`);
    lines.push(`- **Confidence:** ${proposal.confidence} · **Reversible:** ${proposal.reversible ? 'Yes' : 'No'}`);
    lines.push(`- **Recommendation:** ${proposal.recommended === 'no' ? 'Skip / keep as is' : 'Apply'}`);
    lines.push(`- **Why:** ${proposal.why}`);
    lines.push(`- **Details:** ${proposal.detail}`);
    lines.push(`- **Evidence:** ${proposal.evidenceIds.join(', ')}`);
    lines.push('');
  }
  lines.push('## How to run this recalibration');
  lines.push('');
  lines.push('- Start with a 2-sentence bottom line summarizing the highest-leverage choices.');
  lines.push('- Group related decisions and ask one crisp question at a time so the user can reply with minimal friction.');
  lines.push('- Do not edit routines, create routines, or change standing rules until the user confirms.');
  lines.push('- If the user says to skip or defer an item, note it cleanly without pushing.');
  lines.push('');
  return lines.join('\n');
}

/**
 * Routes Deep Dream proposals according to friction threshold:
 * - 0 → silent
 * - 1..(threshold-1) → Action Items
 * - >= threshold → staged Morning Recalibration brief
 */
export function routeDreamProposals(root, proposals, { settings, dreamId, summary = '', now = Date.now() } = {}) {
  const list = Array.isArray(proposals) ? proposals : [];
  if (!list.length) return { route: 'silent', actionItemIds: [], recalibration: null };

  // Filter out proposals already open in Action Items.
  const openKeys = new Set(openDecisions(root).map(item => item.key).filter(Boolean));
  const fresh = list.filter(proposal => !openKeys.has(`dream:${proposal.key}`));
  if (!fresh.length) return { route: 'silent', actionItemIds: [], recalibration: null };

  const threshold = settings?.recalibrationThreshold ?? 3;
  const useRecalibration = settings?.recalibration !== false && fresh.length >= threshold;

  if (!useRecalibration) {
    const actionItemIds = [];
    for (const proposal of fresh) {
      const detail = `${proposal.detail}${proposal.routineId ? `\n\nRoutine: ${proposal.routineId}` : ''}`;
      if (secretKind(`${proposal.title}\n${detail}\n${proposal.why}`)) continue;
      try {
        const filed = fileActionItem(root, {
          key: `dream:${proposal.key}`,
          from: 'Dreaming',
          title: proposal.title,
          detail,
          why: proposal.why,
          answerTo: { kind: 'action' },
          choices: [
            { value: 'hobkin', label: 'Apply with hobkin' },
            { value: 'done', label: 'Already handled' },
            { value: 'drop', label: 'Skip' },
          ],
          recommended: proposal.recommended === 'no' ? 'drop' : 'hobkin',
          reversible: proposal.reversible !== false,
          sure: proposal.confidence ?? 'medium',
        }, now);
        actionItemIds.push(filed.id);
      } catch {
        // Validation errors on one proposal never block others.
      }
    }
    return { route: actionItemIds.length ? 'actions' : 'silent', actionItemIds, recalibration: null };
  }

  const day = userDay(now).date;
  const { dir, recalibrationBrief } = dreamPaths(root);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const briefPath = recalibrationBrief(day);
  const content = formatRecalibrationBrief(day, { dreamId, summary, proposals: fresh });
  writePrivate(briefPath, content);

  const recalibration = {
    day,
    dreamId,
    briefPath,
    count: fresh.length,
    titles: fresh.slice(0, 6).map(item => item.title),
    createdAt: new Date(now).toISOString(),
  };
  return { route: 'recalibration', actionItemIds: [], recalibration };
}

/**
 * Decides whether a staged Morning Recalibration can be delivered right now.
 * Overnight dreams wait until outside quiet hours (or until the user is actively present).
 */
export function canDeliverRecalibration(root, app, pending, { now = Date.now(), immediate = false } = {}) {
  if (!pending) return false;
  if (immediate) return true;
  const presence = typeof app?.presence === 'function' ? app.presence() : app?.presence;
  if (presence && isPresent(presence, now)) {
    // If user is explicitly inside configured quiet hours, still wait unless they manually triggered.
    const configured = readConfiguredQuietHours(root);
    if (configured && inClockWindow(now, configured)) return false;
    return true;
  }
  if (isInQuietWindow(root, now)) return false;
  // Without explicit presence data, avoid waking before 07:00 or after 21:00 local time.
  const hour = new Date(now).getHours();
  return hour >= 7 && hour < 21;
}

/**
 * Materializes a staged `pendingRecalibration` into a durable hobkin (deduplicating against any open recalibration hobkin).
 */
export async function deliverPendingRecalibration(root, app, { now = Date.now(), immediate = false } = {}) {
  const state = readDreamState(root);
  const pending = state.pendingRecalibration;
  if (!pending) return { delivered: false };
  if (!app?.hobkins) return { delivered: false, deferred: true };
  if (!canDeliverRecalibration(root, app, pending, { now, immediate })) {
    return { delivered: false, deferred: true };
  }

  const settings = readDreamSettings(root);
  const briefPrompt = [
    `Read the Morning Recalibration brief at \`${pending.briefPath}\` (${pending.count} proposals from overnight dreaming).`,
    'Present a concise bottom-line summary (under 120 words) of the top proposals and ask the user which ones they want to act on or discuss first.',
    'Do not edit routines, standing rules, or memories until the user confirms.',
  ].join('\n');

  // Deduplicate: if an earlier recalibration hobkin is still open, reuse it instead of spawning a second one.
  const existingId = state.openRecalibrationHobkinId;
  const existing = existingId ? app.hobkins.records?.[existingId] : null;
  if (existing && existing.state !== 'ended') {
    try {
      await app.hobkins.say(existing.id, { text: briefPrompt });
      writeDreamState(root, { pendingRecalibration: null });
      app.requestRefresh?.();
      return { delivered: true, reused: true, hobkinId: existing.id };
    } catch {
      // If reusing failed (e.g., busy or closed in race), fall through to spawn or retry next tick.
      return { delivered: false, deferred: true };
    }
  }

  try {
    const started = await app.hobkins.start({
      title: `Morning recalibration — ${pending.day}`,
      cwd: dreamPaths(root).home,
      engine: { kind: 'tier', tier: settings.tier === 'fast' ? 'fast' : 'mid' },
      text: briefPrompt,
      origin: 'dream',
    });
    writeDreamState(root, {
      pendingRecalibration: null,
      openRecalibrationHobkinId: started.id,
    });
    app.requestRefresh?.();
    return { delivered: true, reused: false, hobkinId: started.id };
  } catch (error) {
    writeDreamState(root, { lastError: String(error?.message ?? error) });
    return { delivered: false, error: String(error?.message ?? error) };
  }
}
