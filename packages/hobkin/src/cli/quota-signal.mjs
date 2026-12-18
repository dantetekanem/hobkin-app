// Only inspect provider errors. Never search a transcript, tool output or assistant content for these words.
const limitCode = /^(?:429|resource_exhausted|insufficient_quota|quota_exceeded|rate_limit(?:ed|_error|_exceeded)?|(?:subscription_sharing_(?:workplace_individual_)?)?usage_limit_(?:reached|exceeded))$/i;
const limitWords = [
  /^(?:429(?!\s+tokens\b)|too many requests|server requested \d+s retry delay|resource_exhausted)\b/i,
  /^(?:(?:individual |model |daily )?quota (?:reached|exceeded|exhausted)|rate[ _-]?limit(?:ed|[ _-](?:exceeded|reached|error)))\b/i,
  /^(?:claude ai |the |monthly )?usage limit (?:has been )?(?:reached|exceeded)\b/i,
  /^you(?:['’]ve| have) (?:hit|reached) your (?:chatgpt (?:workspace's )?)?(?:(?:session|weekly|monthly|daily|usage|rate) )*limit\b/i,
  /^you(?:['’]ve| have) (?:exceeded your current quota|reached (?:your monthly|today's) Google AI Ultra (?:allowance|limit))\b/i,
];
const unrelated = /^(?:401|403|unauthenticated|unauthorized|permission[ _]denied|auth(?:entication)?[ _](?:failed|error)|invalid[ _]api[ _]key|hook|tool)\b/i;
const scalar = value => typeof value === 'string' || typeof value === 'number';

function instant(value) {
  if (scalar(value) && /^\d{10}(?:\d{3})?$/.test(value)) return Number(value) * (Number(value) < 1e10 ? 1000 : 1);
  if (typeof value === 'string' && /^\d{4}-\d\d-\d\dT/.test(value)) {
    try { return Temporal.Instant.from(value).epochMilliseconds; } catch { return null; }
  }
  return null;
}

function duration(text) {
  const units = { d: 86400, h: 3600, m: 60, s: 1 };
  let seconds = 0;
  let rest = text;
  for (let i = 0; i < 4; i++) {
    const part = /^(\d+(?:\.\d+)?)\s*(days?|d|hours?|hrs?|h|minutes?|mins?|m|seconds?|secs?|s)(?![a-z])\s*/i.exec(rest);
    if (!part) break;
    seconds += Number(part[1]) * units[part[2][0].toLowerCase()];
    rest = rest.slice(part[0].length);
  }
  return seconds && /^[.,;)]|^$/.test(rest) ? Math.ceil(seconds * 1000) : null;
}

// Claude Code reports a wall clock, sometimes with a month and day. Do calendar arithmetic in that zone.
function claudeClock(text, now) {
  const clock = /\bresets? (?:at )?(?:([a-z]{3}) (\d{1,2}),? )?(\d{1,2})(?::(\d\d))?\s*([ap]m)\s*\(([^)]+)\)/i.exec(text);
  if (!clock || +clock[3] < 1 || +clock[3] > 12) return null;
  const [, month, day, hour, minute = '0', meridiem, zone] = clock;
  try {
    const local = Temporal.Instant.fromEpochMilliseconds(now).toZonedDateTimeISO(zone);
    const date = month ? { month: 'jan feb mar apr may jun jul aug sep oct nov dec'.split(' ').indexOf(month.toLowerCase()) + 1, day: +day } : {};
    let reset = local.with({ ...date, hour: +hour % 12 + (/pm/i.test(meridiem) ? 12 : 0), minute: +minute, second: 0, millisecond: 0 },
      { overflow: 'reject', disambiguation: 'reject', offset: 'ignore' });
    if (reset.epochMilliseconds <= now) reset = reset.add(month ? { years: 1 } : { days: 1 });
    return reset.epochMilliseconds;
  } catch { return null; }
}

function retryAfter(value, now) {
  if (!scalar(value)) return null;
  if (/^\d+(?:\.\d+)?$/.test(value)) return now + Math.ceil(Number(value) * 1000);
  if (/^[A-Za-z]{3}, .* GMT$/.test(value)) return Date.parse(value);
  return null;
}

function structuredDeadline(part, now) {
  const headers = part.headers;
  const header = name => headers instanceof Headers ? headers.get(name) : headers?.[name] ?? headers?.[name.toLowerCase()];
  const ms = part.retryAfterMs ?? header('Retry-After-Ms');
  const delay = part.retryDelay ?? part.retryAfter;
  const wait = typeof delay === 'string' && duration(delay);
  return instant(part.resetAt ?? part.resetsAt ?? part.reset_at ?? part.resets_at ?? part.quotaResetTime ?? part.quotaResetTimeStamp)
    ?? (scalar(ms) && /^\d+$/.test(ms) ? now + Number(ms) : null)
    ?? retryAfter(header('Retry-After') ?? delay ?? part.retry_after ?? part.retryAfterSeconds ?? part.resets_in_seconds, now)
    ?? instant(header('X-RateLimit-Reset') ?? header('anthropic-ratelimit-unified-reset'))
    ?? (wait ? now + wait : null);
}

/** A terminal provider refusal, with only a verified future deadline if one was supplied. */
export function quotaSignal(error, now = Date.now()) {
  // Follow only known error envelopes, including ACP Error.data and serialized Pi errors.
  const parts = [error];
  const messages = [];
  let limited = false;
  for (let i = 0; i < parts.length && i < 20; i++) {
    const part = parts[i];
    if (typeof part === 'string') {
      const text = part.trim().slice(0, 8192).replace(/^(?:\d\d?:\d\d:\d\d [AP]M|HTTP|API error:|Codex error:|Error:)\s*/i, '');
      messages.push(text);
      const json = text.replace(/^429[: ]+\s*/i, '');
      if (json.startsWith('{')) {
        try { parts.push(JSON.parse(json)); } catch { /* Not a structured failure. */ }
      }
      if (unrelated.test(text)) return null;
      limited ||= limitCode.test(text) || limitWords.some(pattern => pattern.test(text));
    } else if (part && typeof part === 'object') {
      if (part.role && (part.role !== 'assistant' || part.stopReason !== 'error')) return null;
      if (typeof part.type === 'string' && part.type.startsWith('tool')) return null;
      const codes = [part.status, part.statusCode, part.code, part.type, part.reason].filter(scalar);
      if (codes.some(code => unrelated.test(code))) return null;
      limited ||= codes.some(code => limitCode.test(code));
      parts.push(...[part.error, part.errorMessage, part.message, part.data, part.response, part.metadata].filter(Boolean));
      if (Array.isArray(part.details)) parts.push(...part.details.slice(0, 6));
    }
  }
  if (!limited) return null;
  const future = time => Number.isSafeInteger(time) && time > now && time <= 8640000000000000;
  for (const part of parts) {
    if (!part || typeof part !== 'object') continue;
    const resetAt = structuredDeadline(part, now);
    if (future(resetAt)) return { resetAt };
  }
  for (const text of messages) {
    const relative = /\b(?:resets? in|try again in|retry in|please wait|retry after)\s+~?(.+)/i.exec(text)?.[1]
      ?? /\bserver requested (\d+s) retry delay/i.exec(text)?.[1];
    const resetAt = instant(/\bresets? at (\S+)/i.exec(text)?.[1]?.replace(/\.$/, '')) ?? claudeClock(text, now)
      ?? retryAfter(/\bretry-after:\s*([^\r\n]+)/i.exec(text)?.[1], now)
      ?? (relative && now + duration(relative));
    if (future(resetAt)) return { resetAt };
  }
  return { resetAt: null };
}
