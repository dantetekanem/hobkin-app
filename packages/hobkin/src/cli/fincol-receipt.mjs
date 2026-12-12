// The collector writes one ASCII line per observation, independently of both log streams.
// Treat every field as untrusted. Only the verification pass can establish ledger coverage.
const PREFIX = 'FINCOL/1 ';
const MAX_LINE = 1024;
const PROVIDERS = ['scotia', 'wealthsimple'];
const BALANCES = ['chequing', 'rrsp', 'tfsa', 'savings'];
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value);
const count = value => Number.isSafeInteger(value) && value >= 0;
const utc = value => typeof value === 'string' && value.length === 24 && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value;
const only = (obj, keys) => Object.keys(obj).every(key => keys.includes(key));

export function isFincol(schedule) {
  return schedule.id === 'morning-fincol-collection' || /(?:^|[\s/'"])fincol(?=$|[\s'";|&])/.test(schedule.confirm?.runCommand);
}

function safeUpload(event) {
  const { provider, type, startedAt, finishedAt, outcome, http, requestId, ...extra } = event;
  if (!utc(startedAt) || !utc(finishedAt) || finishedAt < startedAt ||
      !(http === null || (count(http) && http >= 100 && http <= 599)) ||
      !(requestId === null || uuid(requestId))) return false;
  const success = http >= 200 && http < 300;
  if (outcome === 'http_error' && (!http || success)) return false;
  if (outcome === 'not_sent' && (http !== null || requestId !== null)) return false;
  const failure = ['not_sent', 'unknown', 'http_error'].includes(outcome);
  if (!failure && !success) return false;
  if (provider === 'scotia') {
    return (failure || outcome === 'accepted') && only(extra, ['importId', 'suffix']) &&
      (extra.importId == null || (count(extra.importId) && extra.importId > 0)) &&
      (extra.suffix == null || (typeof extra.suffix === 'string' && /^[a-f0-9]{16}$/i.test(extra.suffix)));
  }
  const counts = ['created', 'duplicates', 'tfsaCreated', 'tfsaDuplicates'];
  const { balancesSent, observedAt, responseMembers } = extra;
  return (failure || outcome === 'import_reported') && only(extra, [...counts, 'balancesSent', 'observedAt', 'responseMembers']) &&
    counts.every(key => extra[key] == null || count(extra[key])) &&
    (observedAt == null || utc(observedAt)) &&
    (responseMembers === undefined || ['missing', 'transactions', 'transactions_and_activities'].includes(responseMembers)) &&
    (balancesSent === undefined || (Array.isArray(balancesSent) && balancesSent.length <= BALANCES.length &&
      balancesSent.every(key => BALANCES.includes(key)) && new Set(balancesSent).size === balancesSent.length));
}

function safeEvent(event) {
  if (!event || !PROVIDERS.includes(event.provider)) return false;
  const { provider, type, ...data } = event;
  switch (type) {
    case 'skipped': return utc(data.at) && only(data, ['at']);
    case 'start': return utc(data.at) && ['initial', 'retry', 'forced'].includes(data.attempt) && only(data, ['at', 'attempt']);
    case 'plan': return count(data.expected) && data.expected <= 2 && only(data, ['expected']);
    case 'upload': return safeUpload(event);
    case 'failure': return ['startup', 'login', 'balances', 'download', 'upload'].includes(data.stage) && only(data, ['stage']);
    case 'end': return utc(data.at) && count(data.exit) && data.exit <= 255 && only(data, ['at', 'exit']);
    default: return false;
  }
}

function correlated(upload) {
  if (upload.outcome === 'accepted') return !!(upload.importId || upload.suffix);
  return upload.outcome === 'import_reported' && upload.http === 200 && !!upload.requestId &&
    [upload.created, upload.duplicates, upload.tfsaCreated, upload.tfsaDuplicates].every(count) &&
    Array.isArray(upload.balancesSent) && (!upload.balancesSent.length || !!upload.observedAt) &&
    (upload.responseMembers === 'transactions_and_activities' ||
      (upload.responseMembers === 'transactions' && upload.tfsaCreated === 0 && upload.tfsaDuplicates === 0));
}

function summarize(events, { startedAt, finishedAt, timedOut, exit }, invalid) {
  const providers = Object.fromEntries(PROVIDERS.map(name => [name, { status: 'missing', expected: null, uploads: [] }]));
  const seen = new Set();
  let previous = startedAt;
  invalid ||= !utc(startedAt) || !utc(finishedAt) || startedAt > finishedAt;
  for (const event of events) {
    const { type, provider, at, ...data } = event;
    const p = providers[provider];
    const start = at ?? data.startedAt;
    if (start && (start < previous || (at ?? data.finishedAt) > finishedAt)) {
      invalid = true;
      continue;
    }
    if (start) previous = at ?? data.finishedAt;
    if (p.status === 'missing' && type === 'skipped') {
      Object.assign(p, { status: 'skipped', at });
    } else if (p.status === 'missing' && type === 'start') {
      Object.assign(p, { status: 'incomplete', attempt: data.attempt, startedAt: at });
    } else if (!p.startedAt || p.finishedAt) {
      invalid = true;
    } else if (type === 'plan' && p.expected === null && !p.stage) {
      p.expected = data.expected;
    } else if (type === 'upload' && p.uploads.length < p.expected && !p.stage) {
      for (const key of ['requestId', 'importId', 'suffix']) {
        if (!data[key]) continue;
        const ref = `${key}:${data[key]}`.toLowerCase();
        if (seen.has(ref)) invalid = true;
        seen.add(ref);
      }
      if (data.observedAt && (data.observedAt < p.startedAt || data.observedAt > start)) invalid = true;
      p.uploads.push(data);
    } else if (type === 'failure' && !p.stage) {
      p.stage = data.stage;
    } else if (type === 'end') {
      p.exit = data.exit;
      p.finishedAt = at;
      if (p.exit || p.stage || p.uploads.some(u => ['not_sent', 'http_error'].includes(u.outcome))) {
        p.status = p.uploads.some(correlated) ? 'partial_failure' : 'failed';
      } else if (p.expected === p.uploads.length && (provider === 'scotia' || p.expected === 2) && p.uploads.every(correlated)) {
        p.status = p.expected ? 'reported' : 'no_uploads';
      }
    } else invalid = true;
  }
  const all = Object.values(providers);
  let status = 'incomplete';
  if (!events.length && !invalid) status = 'missing';
  else if (!invalid && !timedOut) {
    if (all.some(p => ['failed', 'partial_failure'].includes(p.status))) {
      status = all.some(p => p.uploads.some(correlated)) ? 'partial_failure' : 'failed';
    } else if (exit === 0 && all.every(p => ['skipped', 'reported', 'no_uploads'].includes(p.status))) {
      status = all.some(p => p.status === 'skipped') ? 'needs_prior_proof' : 'reported';
    }
  }
  return { version: 1, status, ledgerCoverage: 'unverified', invalid, providers };
}

/** Drain arbitrarily long output, retaining at most twelve strictly typed frames. */
export function fincolCapture() {
  const events = [];
  let line = '', dropping = false, invalid = false;
  function accept() {
    if (!line.startsWith(PREFIX)) return;
    try {
      const event = JSON.parse(line.slice(PREFIX.length));
      if (events.length < 12 && safeEvent(event)) events.push(event);
      else invalid = true;
    } catch { invalid = true; }
  }
  return {
    push(chunk) {
      const text = String(chunk);
      for (let i = 0; i < text.length;) {
        const newline = text.indexOf('\n', i);
        const end = newline === -1 ? text.length : newline;
        if (!dropping) {
          line += text.slice(i, Math.min(end, i + MAX_LINE));
          if (line.length >= MAX_LINE) {
            if (line.startsWith(PREFIX)) invalid = true;
            dropping = true;
          }
        }
        if (newline === -1) break;
        if (!dropping) accept();
        line = '';
        dropping = false;
        i = end + 1;
      }
    },
    finish(command) {
      return summarize(events, command, invalid || line.startsWith(PREFIX));
    },
  };
}
