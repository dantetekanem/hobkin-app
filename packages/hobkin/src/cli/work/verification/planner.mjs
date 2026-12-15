/** This is admission, never a timer. No clock can turn a running check into a failure. */
export const PLAN_MS = 10_000;

export const estimate = (rule, history) => history[rule.digest] ?? rule.estimateMs ?? (rule.engine === 'bombadil' ? 4500 : 1500);

export function planBatch(rules, history, remaining = PLAN_MS) {
  const candidates = rules.map(rule => ({ ...rule, estimateMs: estimate(rule, history) }))
    .sort((a, b) => a.estimateMs - b.estimateMs);
  return candidates.filter(({ estimateMs }) => {
    if (!Number.isFinite(estimateMs) || estimateMs < 0 || estimateMs > remaining) return false;
    remaining -= estimateMs;
    return true;
  });
}

/** A measurement of active work for whole changes, not the time spent waiting for an idle worker. */
export function summarize(samples) {
  const ms = samples.toSorted((a, b) => a - b);
  const count = ms.length;
  if (!count) return { count };
  const medianMs = (ms[Math.floor((count - 1) / 2)] + ms[Math.floor(count / 2)]) / 2;
  const p90Ms = ms[Math.ceil(count * 0.9) - 1];
  return { count, medianMs, p90Ms, medianUnder2s: medianMs < 2000, p90Under5s: p90Ms < 5000 };
}
