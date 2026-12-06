/**
 * Smart routine & report categories: optional explicit frontmatter `category`, exact template lookup, and a
 * deterministic weighted auto-fit classifier across id, title, context paths, cwd and prompt so every existing
 * routine gets a clean category on day one without manual tagging.
 */

export const CATEGORY_SLUG = /^[a-z0-9][a-z0-9-]{0,31}$/;

/** Built-in routine categories in display order. Custom valid slugs are also accepted. */
export const ROUTINE_CATEGORIES = Object.freeze([
  'communication',
  'calendar',
  'finances',
  'health',
  'code',
  'projects',
  'home',
  'life',
  'general',
]);

/** Human-readable labels for built-in routine and non-routine report categories. */
export const CATEGORY_LABELS = Object.freeze({
  communication: 'Communication',
  calendar: 'Calendar & Day',
  finances: 'Finances',
  health: 'Health',
  code: 'Code & Dev',
  projects: 'Projects',
  home: 'Home',
  life: 'Life',
  general: 'General',
  work: 'Work mode',
  'catch-up': 'Catch-up',
  dream: 'Dreaming',
});

export function validCategory(value) {
  return typeof value === 'string' && CATEGORY_SLUG.test(value);
}

/** Exact mapping from shipped routine template IDs (without `@version`) to categories. */
const TEMPLATE_CATEGORY = Object.freeze({
  email: 'communication',
  slack: 'communication',
  'morning-brief': 'calendar',
  meetings: 'calendar',
  'meeting-prep': 'calendar',
  'end-of-day': 'calendar',
  'weekly-plan': 'calendar',
  'weekly-review': 'calendar',
  'deadlines-ahead': 'calendar',
  'focus-check': 'calendar',
  priorities: 'calendar',
  money: 'finances',
  runway: 'finances',
  health: 'health',
  'review-queue': 'code',
  'dependency-watch': 'code',
  'deploy-follow-up': 'code',
  'quality-check': 'code',
  'disk-space': 'code',
  'tool-drift': 'code',
  'tools-worth-adding': 'code',
  'agent-sessions': 'code',
  unblocker: 'code',
  'project-blockers': 'projects',
  'project-milestones': 'projects',
  'business-leads': 'projects',
  competitors: 'projects',
  'worth-writing-about': 'projects',
  home: 'home',
  'important-dates': 'life',
  'something-to-enjoy': 'life',
  reading: 'life',
  paperwork: 'life',
  wins: 'life',
  'job-openings': 'life',
  'job-applications': 'life',
  interviews: 'life',
});

/**
 * Weighted keyword rules for auto-fit classification. Compound high-precision phrases carry higher weights so
 * e.g. "home-assistant-health" classifies as `home` instead of `health`, and billing/bank follow-ups classify as
 * `finances` rather than generic `communication`.
 */
const RULES = [
  // High-precision compounds first
  { category: 'home', weight: 9, pattern: /\b(?:home[\s_-]?assistant|smart[\s_-]?home|hass|zigbee|mqtt|node[\s_-]?red|proxmox|thermostat|camera[\s_-]?watcher)\b/i },
  { category: 'finances', weight: 8, pattern: /\b(?:fincol|financial[\s_-]?freedom|wealthsimple|bank[\s_-]?change|credit[\s_-]?card|amazon[\s_-]?return|refund|billing|invoice|payroll|tax(?:es|ation)?|runway|net[\s_-]?worth|budget(?:ing)?|mortgage|lease[\s_-]?payment|car[\s_-]?finance|auto[\s_-]?finance)\b/i },
  { category: 'projects', weight: 8, pattern: /\b(?:niw|eb-?2|uscis|ircc|express[\s_-]?entry|visa|immigration|ieee|publication|manuscript|milestone|roadmap|patent|grant|thesis)\b/i },
  { category: 'code', weight: 10, pattern: /\b(?:security[\s_-]?boundar|worktree|pull[\s_-]?request|review[\s_-]?queue|coding[\s_-]?harness|pi[\s_-]?package|extension[\s_-]?growth|repo[\s_-]?spec|dependency[\s_-]?watch|old[\s_-]?report[\s_-]?cleanup|ai[\s_-]?dev[\s_-]?news)\b/i },
  { category: 'code', weight: 8, pattern: /\b(?:github|gitlab|ci\/cd|deploy(?:ment)?|codebase|lint(?:er)?|tla\+?|typescript|rust|rails|bun|docker)\b/i },
  { category: 'calendar', weight: 8, pattern: /\b(?:morning[\s_-]?brief|end[\s_-]?of[\s_-]?day|weekly[\s_-]?plan|weekly[\s_-]?review|meeting[\s_-]?prep|focus[\s_-]?check|attention[\s_-]?and[\s_-]?priorit|calendar[\s_-]?deadline)\b/i },
  { category: 'communication', weight: 8, pattern: /\b(?:email[\s_-]?follow|gmail|dmarc|inbox[\s_-]?zero|slack|discord|whatsapp|unread[\s_-]?thread|travel[\s_-]?email)\b/i },
  { category: 'life', weight: 8, pattern: /\b(?:family[\s_-]?present|birthday|anniversary|enjoyable[\s_-]?nearby|job[\s_-]?opening|job[\s_-]?application|interview[\s_-]?prep)\b/i },

  // Broad domain keywords
  { category: 'communication', weight: 4, pattern: /\b(?:email|mail|inbox|reply|replies|thread|threads|message|messages|dm|dms|mention|mentions|newsletter|correspondence|follow[\s_-]?up|followup)\b/i },
  { category: 'calendar', weight: 4, pattern: /\b(?:calendar|schedule|meetings?|deadlines?|agenda|priorit(?:y|ies)|focus|daily[\s_-]?plan|weekly|reminders?|appointments?)\b/i },
  { category: 'finances', weight: 4, pattern: /\b(?:finance|finances|financial|money|spend(?:ing)?|expense|expenses|bank|banking|subscription|subscriptions|trial|trials|cancel(?:lation)?|renewal|renewals|charge|charges|payment|payments|account|savings|invest(?:ment|ing)?|duolingo|google[\s_-]?ai[\s_-]?(?:pro|ultra)|developer[\s_-]?account)\b/i },
  { category: 'health', weight: 5, pattern: /\b(?:health|fitness|workout|exercise|weight|sleep|nutrition|diet|calories|steps|doctor|medical|dental|medication|supplement|habit|habits|walk|running|gym|wellness|mental[\s_-]?health)\b/i },
  { category: 'code', weight: 4, pattern: /\b(?:code|coding|repo|repos|repository|git|branch|branches|commit|commits|pr|prs|tests?|bug|bugs|build|release|server|cli|package|packages|extension|extensions|skill|skills|sdk|api|llm|harness|dev|software|security|disk[\s_-]?space)\b/i },
  { category: 'projects', weight: 4, pattern: /\b(?:project|projects|writing|essay|article|blog|paper|papers|research|event|events|conference|speaking|leadership|committee|portfolio|deliverable|blocker|blockers|goal|goals)\b/i },
  { category: 'home', weight: 4, pattern: /\b(?:home|house|apartment|rent|landlord|utilities|hydro|internet|iot|sensor|sensors|device|devices|garage|yard|maintenance|repair|package[\s_-]?delivery|shipping|tracking|car|vehicle|kia|mazda|insurance)\b/i },
  { category: 'life', weight: 3, pattern: /\b(?:family|partner|gift|gifts|present|presents|holiday|vacation|travel|trip|flight|hotel|restaurant|concert|outing|weekend|book|books|reading|learning|french|language|paperwork|passport|errand|errands|wins)\b/i },
];

const cleanTokens = value => String(value ?? '').trim();

function scoreText(scores, text, multiplier, capPerRule = 2) {
  if (!text) return;
  for (const { category, weight, pattern } of RULES) {
    const global = new RegExp(pattern.source, pattern.flags.includes('g') ? pattern.flags : `${pattern.flags}g`);
    let hits = 0;
    for (const _ of text.matchAll(global)) {
      if (++hits >= capPerRule) break;
    }
    if (hits > 0) scores.set(category, (scores.get(category) ?? 0) + weight * multiplier * hits);
  }
}

/**
 * Determines the best category for a routine: explicit frontmatter first, then shipped template ID, then weighted
 * keyword scoring across id (x4), title (x3), context+cwd (x2), and prompt (x1).
 */
export function autoFitCategory(routine = {}) {
  if (validCategory(routine.category)) {
    return { category: routine.category, source: 'explicit', confidence: 'high' };
  }
  const templateId = typeof routine.template === 'string' ? routine.template.split('@')[0] : null;
  if (templateId && Object.hasOwn(TEMPLATE_CATEGORY, templateId)) {
    return { category: TEMPLATE_CATEGORY[templateId], source: 'template', confidence: 'high' };
  }

  const scores = new Map();
  scoreText(scores, cleanTokens(routine.id), 4, 2);
  scoreText(scores, cleanTokens(routine.title), 3, 2);
  const pathHints = [
    typeof routine.cwd === 'string' ? routine.cwd.split(/[\\/]/).slice(-2).join(' ') : '',
    ...(Array.isArray(routine.context) ? routine.context : []),
  ].filter(Boolean).join(' ');
  scoreText(scores, pathHints, 2, 2);
  // Prompt carries rich domain context, capped per rule so verbose boilerplate never swamps id/title signals.
  scoreText(scores, cleanTokens(routine.prompt).slice(0, 4000), 1, 2);

  if (routine.cadence === 'annual') {
    scores.set('life', (scores.get('life') ?? 0) + 6);
  }

  let best = null;
  let bestScore = 0;
  let runnerUp = 0;
  for (const category of ROUTINE_CATEGORIES) {
    const score = scores.get(category) ?? 0;
    if (score > bestScore) {
      runnerUp = bestScore;
      bestScore = score;
      best = category;
    } else if (score > runnerUp) {
      runnerUp = score;
    }
  }

  if (!best || bestScore === 0) {
    return { category: 'general', source: 'default', confidence: 'low' };
  }
  const margin = bestScore - runnerUp;
  const confidence = bestScore >= 16 && margin >= 6 ? 'high' : bestScore >= 6 ? 'medium' : 'low';
  return { category: best, source: 'auto', confidence };
}

/**
 * Resolves the category for any report row using loaded routines first, then built-in non-routine sources
 * (`catch-up`, `dream`, `work.*`, `session.*`), falling back to auto-fit on the report's scheduleId and title.
 */
export function reportCategory(report = {}, schedulesById = new Map()) {
  if (validCategory(report.category)) return report.category;
  const scheduleId = typeof report.scheduleId === 'string' ? report.scheduleId : '';
  if (scheduleId === 'catch-up') return 'catch-up';
  if (scheduleId === 'dream' || scheduleId === 'daily/dream') return 'dream';
  if (scheduleId.startsWith('work.') || scheduleId.startsWith('session.')) return 'work';

  const schedule = scheduleId ? schedulesById.get(scheduleId) : null;
  if (schedule) return autoFitCategory(schedule).category;
  return autoFitCategory({ id: scheduleId, title: report.title ?? '', prompt: '' }).category;
}
