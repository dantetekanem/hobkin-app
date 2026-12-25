/**
 * Where each subscription is heading, from what `hobkin usage` read. Pure, and the same rules as pi-extended-teams'
 * `src/choice/quota.ts`, so the main chat and an agent with helpers of its own are told the same.
 */
const HOUR = 3600000;
const WINDOW_HOURS = { '5h': 5, '7d': 168 };
// A burst fades back to the usual pace: over 30 days, three hours after a busy hour the pace was under half of it.
const FADE_HOURS = 3;
const SAMPLE_GAP_MS = 5 * 60000;
const SAMPLE_KEPT_MS = 6 * HOUR;
const SAME_RESET_MS = 10 * 60000;
const OLD_MS = 30 * 60000;

/** The windows an outlook can be worked out for: open now, of a length it knows, and for every model of the plan. */
export const openWindowsOf = (plan, now) => plan.windows.filter(window => WINDOW_HOURS[window.id] && !window.model && window.resetAt > now);

/** Adds a reading to the short memory that tells how fast each window is going. Skips failed fallbacks and timestamps each sample with its source reading time. */
export function withSample(samples, plans, now) {
  const kept = samples.filter(sample => sample.at <= now && now - sample.at <= SAMPLE_KEPT_MS);
  for (const plan of plans) {
    if (plan.problem) continue;
    const planAt = Date.parse(plan.at ?? '');
    const sampleAt = Number.isFinite(planAt) ? planAt : now;
    if (sampleAt > now || now - sampleAt > SAMPLE_KEPT_MS) continue;
    for (const { id, leftPercent, resetAt } of openWindowsOf(plan, now)) {
      const last = kept.findLast(sample => sample.plan === plan.id && sample.window === id);
      if (!last || sampleAt - last.at >= SAMPLE_GAP_MS) kept.push({ at: sampleAt, plan: plan.id, window: id, leftPercent, resetAt });
    }
  }
  return kept;
}

function paces(plan, window, samples, now) {
  // Right after a reset the first percent says nothing about the week, so the pace is taken over at least a seventh of it.
  const elapsed = Math.max(1, WINDOW_HOURS[window.id] / 7, WINDOW_HOURS[window.id] - (window.resetAt - now) / HOUR);
  const hourAgo = samples.findLast(sample => sample.plan === plan.id && sample.window === window.id
    && Math.abs(sample.resetAt - window.resetAt) < SAME_RESET_MS && now - sample.at >= HOUR - SAMPLE_GAP_MS && now - sample.at <= 3 * HOUR);
  return {
    usual: (100 - window.leftPercent) / elapsed,
    recent: hourAgo ? Math.max(0, hourAgo.leftPercent - window.leftPercent) / ((now - hourAgo.at) / HOUR) : null,
  };
}

export function outlook(plan, window, samples, now) {
  const { usual, recent } = paces(plan, window, samples, now);
  const pace = recent ?? usual;
  const used = hours => usual * hours + (pace - usual) * FADE_HOURS * (1 - Math.exp(-hours / FADE_HOURS));
  const resetInHours = (window.resetAt - now) / HOUR;
  let emptyInHours = null;
  if (window.leftPercent <= 0) emptyInHours = 0;
  else if (used(resetInHours) >= window.leftPercent) {
    let low = 0, high = resetInHours;
    for (let i = 0; i < 40; i++) {
      const middle = (low + high) / 2;
      if (used(middle) < window.leftPercent) low = middle; else high = middle;
    }
    emptyInHours = high;
  }
  return { recent, emptyInHours, resetInHours, leftAtReset: Math.max(0, window.leftPercent - used(resetInHours)) };
}

function span(hours) {
  if (hours < 1) return `${Math.max(1, Math.round(hours * 60))} min`;
  return hours < 48 ? `${Math.round(hours * 10) / 10} h` : `${Math.round(hours / 24 * 10) / 10} days`;
}

/** One line the main agent can act on without doing the arithmetic itself. */
export function planLine(plan, samples, now) {
  const windows = openWindowsOf(plan, now);
  const week = windows.find(({ id }) => id === '7d');
  const five = windows.find(({ id }) => id === '5h');
  const parts = [];
  if (week) {
    const view = outlook(plan, week, samples, now);
    parts.push(`${week.leftPercent}% of the week left, resets in ${span(view.resetInHours)}`);
    if (view.recent >= 1) parts.push(`used ${Math.round(view.recent)}% in the last hour`);
    if (view.emptyInHours === null) parts.push(`at this pace ${Math.round(view.leftAtReset)}% would go unused`);
    else parts.push(view.emptyInHours === 0 ? 'EMPTY until then' : `at this pace it runs out in ${span(view.emptyInHours)} and stays locked ${span(view.resetInHours - view.emptyInHours)}`);
  }
  if (five) {
    const view = outlook(plan, five, samples, now);
    const ends = view.emptyInHours === null ? '' : view.emptyInHours === 0 ? ', EMPTY' : `, runs out in ${span(view.emptyInHours)}`;
    parts.push(`5-hour window ${five.leftPercent}% left${ends}, back in ${span(view.resetInHours)}`);
  }
  for (const window of plan.windows) {
    if (window.model && window.resetAt > now && (!week || window.leftPercent < week.leftPercent)) parts.push(`${window.model} has its own week with ${window.leftPercent}% left`);
  }
  const age = now - Date.parse(plan.at);
  if (plan.problem) {
    parts.push(Number.isFinite(age) && age >= 60000 ? `stale (refresh failed; read ${span(age / HOUR)} ago)` : 'stale (refresh failed)');
  } else if (age > OLD_MS) {
    parts.push(`read ${span(age / HOUR)} ago`);
  }
  return `${plan.name}: ${parts.join('; ')}.`;
}

/** Changes only when the main agent should hear of the plan again: ten points, running out, no longer running out, or flipping stale. */
export const planKey = (plan, samples, now) => `${plan.id}${plan.problem ? '!' : ''}:${openWindowsOf(plan, now)
  .map(window => `${window.id}${Math.ceil(window.leftPercent / 10)}${outlook(plan, window, samples, now).emptyInHours === null ? '' : '!'}`).join(',')}`;
