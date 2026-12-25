import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const SECOND_MS = 1000;
const EPOCH_MS_THRESHOLD = 1e12;
const SESSION_DIRS = new Set(['jobs', 'hobkins', 'sessions']);
/** The status key of what a run's first model request is made of. hobkin keeps it in its event log as `turn_prompt`. */
export const PROMPT_FACTS = 'hobkin/prompt';

const shortHash = text => createHash('sha256').update(text).digest('hex').slice(0, 12);
// Codex puts the system prompt in `instructions`. Anthropic calls it `system`, as text or as text blocks.
const textOf = value => {
  if (typeof value === 'string') return value;
  return Array.isArray(value) ? value.map(part => (typeof part?.text === 'string' ? part.text : '')).join('\n') : '';
};

/**
 * A provider request's instructions and tools as short hashes and sizes, so a request the provider did not cache can be
 * explained: a part whose hash differs from the request before is the likely reason. It never holds their text.
 */
export function promptFacts(payload) {
  const instructions = textOf(payload?.instructions ?? payload?.system);
  const tools = Array.isArray(payload?.tools) ? payload.tools : [];
  const toolText = JSON.stringify(tools);
  return {
    parts: { instructions: shortHash(instructions), tools: shortHash(toolText) },
    sizes: { instructions: instructions.length, tools: toolText.length, toolCount: tools.length },
  };
}

const isNumber = value => value !== undefined && value !== null && value !== '' && Number.isFinite(Number(value));

const resetMs = (resetAt, resetAfterSeconds, now) => {
  if (isNumber(resetAt) && Number(resetAt) > 0) {
    const value = Number(resetAt);
    return value >= EPOCH_MS_THRESHOLD ? Math.round(value) : Math.round(value * SECOND_MS);
  }
  if (isNumber(resetAfterSeconds) && Number(resetAfterSeconds) > 0) {
    return now + Math.round(Number(resetAfterSeconds) * SECOND_MS);
  }
  return null;
};

// The provider states these in seconds and text, and a value it left out stays out.
const windowFrom = (used, minutes, resetAt, { windowSeconds, resetAfterSeconds, now = Date.now() } = {}) => {
  if (!isNumber(used)) return null;
  const resolvedMinutes = isNumber(minutes) && Number(minutes) > 0
    ? Number(minutes)
    : isNumber(windowSeconds) && Number(windowSeconds) > 0
      ? Math.round(Number(windowSeconds) / 60)
      : null;
  const resolvedReset = resetMs(resetAt, resetAfterSeconds, now);
  return {
    usedPercent: Number(used),
    ...(resolvedMinutes !== null ? { windowMinutes: resolvedMinutes } : {}),
    ...(resolvedReset !== null ? { resetAt: resolvedReset } : {}),
  };
};
const named = (primary, secondary) => ({
  ...(primary ? { primary } : {}),
  ...(secondary ? { secondary } : {}),
});
const lowercaseHeaders = headers => {
  if (!headers || typeof headers !== 'object') return null;
  const normalized = {};
  for (const [key, value] of Object.entries(headers)) normalized[key.toLowerCase()] = value;
  return normalized;
};
const fromHeaders = (headers, now = Date.now()) => {
  const lower = lowercaseHeaders(headers);
  if (!lower) return {};
  const [primary, secondary] = ['primary', 'secondary'].map(name => windowFrom(
    lower[`x-codex-${name}-used-percent`],
    lower[`x-codex-${name}-window-minutes`],
    lower[`x-codex-${name}-reset-at`],
    {
      windowSeconds: lower[`x-codex-${name}-window-seconds`],
      resetAfterSeconds: lower[`x-codex-${name}-reset-after-seconds`],
      now,
    },
  ));
  return named(primary, secondary);
};
const fromEvent = ({ rate_limits: limits }, now = Date.now()) => {
  const entries = [limits?.primary ?? limits?.primary_window, limits?.secondary ?? limits?.secondary_window];
  const [primary, secondary] = entries.map(entry => windowFrom(
    entry?.used_percent ?? entry?.usedPercent,
    entry?.window_minutes ?? entry?.windowMinutes,
    entry?.reset_at ?? entry?.resets_at ?? entry?.resetAt,
    {
      windowSeconds: entry?.limit_window_seconds ?? entry?.window_seconds,
      resetAfterSeconds: entry?.reset_after_seconds,
      now,
    },
  ));
  return named(primary, secondary);
};

const subscriptionFileFor = session => (session && SESSION_DIRS.has(basename(dirname(session)))
  ? join(dirname(dirname(session)), 'work', 'subscription.json')
  : null);

/**
 * Watches Codex rate-limit headers and WebSocket stream events in any hobkin-owned Pi session (`jobs`, `hobkins`,
 * or main `sessions`), writing `work/subscription.json` monotonically without reading credentials or making requests.
 */
export function watchSubscriptionUsage(pi) {
  let file = null;
  const save = (windows, now = Date.now()) => {
    if (!file || !Object.keys(windows).length) return;
    const temporary = `${file}.${process.pid}.tmp`;
    try {
      try {
        const existing = JSON.parse(readFileSync(file, 'utf8'));
        const existingMs = Date.parse(existing?.at ?? '');
        if (Number.isFinite(existingMs) && existingMs > now) return;
      } catch {
        // Missing or unreadable file: write the fresh reading.
      }
      mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
      writeFileSync(temporary, JSON.stringify({ at: new Date(now).toISOString(), ...windows }), { mode: 0o600 });
      renameSync(temporary, file);
    } catch {
      // A reading is a help to the owner, and never worth a run.
    }
  };
  pi.on('session_start', (_event, context) => {
    const session = context?.sessionManager?.getSessionFile?.();
    file = subscriptionFileFor(session);
  });
  pi.on('after_provider_response', ({ headers }) => {
    const now = Date.now();
    save(fromHeaders(headers, now), now);
  });
  pi.on('provider_stream_event', ({ data }) => {
    if (data?.type === 'codex.rate_limits') {
      const now = Date.now();
      save(fromEvent(data, now), now);
    }
  });
}

/**
 * Loaded into Hobkin's jobs. The provider puts the subscription's usage on every reply and Pi shows it to extensions,
 * so this reads no credentials and makes no request. It lives in the run's own process, and the owner reads the file.
 */
export default function watchUsage(pi) {
  watchSubscriptionUsage(pi);
  // A run's first request says what its prompt is made of, as a status record that reaches hobkin over Pi's RPC. The
  // handler returns nothing, so every request goes as Pi built it.
  let told = false;
  pi.on('agent_start', () => { told = false; });
  pi.on('before_provider_request', ({ payload }, context) => {
    if (told) return;
    told = true;
    try {
      context.ui.setStatus(PROMPT_FACTS, JSON.stringify(promptFacts(payload)));
    } catch {
      // The facts are a side record, and never worth a run.
    }
  });
}
