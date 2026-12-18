import { loadConfig } from './config.mjs';
import { enrollment } from './remote/credentials.mjs';
import { listFeedback } from './feedback/outbox.mjs';

// Only local policy and local evidence. Never return credential problems (which
// could contain paths), credential identifiers, destinations or report contents.
export function projectPrivacyControl(data, key, shared = null) {
  const remote = shared ? (shared.remote ??= enrollment(data)) : enrollment(data);
  const enrolled = remote.enrolled ? 'enrolled' : remote.problem ? 'unknown' : 'not-enrolled';
  let config;
  if (shared?.hasConfig) {
    config = shared.config;
  } else {
    try { config = loadConfig(data); } catch { /* unavailable is not an observed opt-out */ }
    if (shared) { shared.config = config; shared.hasConfig = true; }
  }
  const usage = key === 'usageEvents';
  if (!usage && key !== 'feedback') throw Error('Unknown privacy control.');
  const setting = config?.[usage ? 'telemetryUpload' : 'feedback']?.enabled;
  const policySource = !config ? 'unknown' : typeof setting === 'boolean' ? 'configured' : usage ? 'enrollment-default' : 'default';
  // Match the production policy: without explicit consent usage upload follows
  // enrollment (and invalid credentials fail closed); feedback defaults on.
  const value = !config ? undefined : typeof setting === 'boolean' ? setting : usage ? remote.enrolled : true;
  const effective = value === undefined ? 'unknown'
    : value === false && policySource !== 'enrollment-default' ? 'disabled'
      : enrolled === 'unknown' ? 'unknown' : enrolled === 'not-enrolled' ? 'not-enrolled' : 'eligible';
  const result = {
    source: usage ? 'telemetry upload policy' : 'feedback outbox policy',
    ...(value === undefined ? { status: 'not observed' } : { value }),
    policySource,
    enrollment: enrolled,
    effective,
    command: usage ? 'hobkin telemetry upload status' : 'hobkin feedback list',
    note: usage
      ? 'Saved usageEvents is a window fallback, not upload consent. Eligibility is not evidence of an upload; enrollment describes usable local credentials, not server verification.'
      : 'Saved feedback is a window checkbox, not outbox consent. Sending requires enrollment and approval of each report’s exact bytes. Counts cover recognized local records only, including sent receipts; eligibility and an empty local inventory never authorize submission.',
  };
  if (usage) return result;
  try {
    const counts = { draft: 0, waiting: 0, refused: 0, void: 0, sent: 0 };
    for (const { state } of listFeedback(data).reports) {
      if (Object.hasOwn(counts, state)) counts[state]++;
    }
    return { ...result, outbox: { status: 'local inventory', counts } };
  } catch {
    return { ...result, outbox: { status: 'not observed' } };
  }
}
