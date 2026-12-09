const exact = (value, ...fields) => !!value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === fields.length && fields.every(field => Object.hasOwn(value, field));
const metric = value => value === null || typeof value === 'number' && Number.isFinite(value) && value >= 0;
const statuses = ['applied','pending','stale','unavailable'];
const statFields = ['fps','slowestMs','refreshHz','viewportWidth','viewportHeight','heapBytes','hostMemoryBytes','homeBytes','backupBytes','cpuPercent','systemMemoryBytes','systemMemoryTotalBytes','conversations','running','recentRuns','tokens','estimatedUsd'];
const routes = ['subscription','sign-in','key','environment','cloud','launcher','connected'];
const plans = ['free','pro','max','team','enterprise','google ai pro','google ai ultra','google ai plus'];
const plan = value => value === null || plans.includes(value);
const availability = value => exact(value,'installed','signedIn','plan','remainingPercent','limits','route') && typeof value.installed === 'boolean' && (value.signedIn === null || typeof value.signedIn === 'boolean') && plan(value.plan) && metric(value.remainingPercent) && (value.remainingPercent === null || value.remainingPercent <= 100) && [null,'key','sign-in'].includes(value.route) && (value.limits === null || Array.isArray(value.limits) && value.limits.length <= 100 && value.limits.every(limit=>exact(limit,'windowSeconds','remainingPercent','resetsAt') && metric(limit.windowSeconds) && metric(limit.remainingPercent) && limit.remainingPercent!==null && limit.remainingPercent<=100 && metric(limit.resetsAt)));
const model = value => value === null || typeof value === 'string' && /^[a-z0-9][a-z0-9_.:/-]{0,119}$/i.test(value) && !value.includes('://');
export const observedModel = value => model(value) ? value : null;
const stats = value => exact(value,...statFields,'model','modelUsage','usageEvidence','telemetryStale') && statFields.every(field => metric(value[field])) && model(value.model) && ['receipt-or-event','saved','mixed','unknown'].includes(value.usageEvidence) && (value.telemetryStale===null || typeof value.telemetryStale==='boolean') && Array.isArray(value.modelUsage) && value.modelUsage.length <= 100 && value.modelUsage.every(row => exact(row,'model','harness','tokens','runs','estimatedUsd') && model(row.model) && [null,'pi','claude','antigravity'].includes(row.harness) && metric(row.tokens) && metric(row.runs) && row.runs !== null && metric(row.estimatedUsd));
const subscriptions = value => exact(value,'expanded','pi','claude','antigravity') && typeof value.expanded === 'boolean' && (value.pi === null || exact(value.pi,...routes) && routes.every(route => Number.isSafeInteger(value.pi[route]) && value.pi[route] >= 0)) && (value.claude === null || availability(value.claude)) && (value.antigravity === null || availability(value.antigravity));
export function isReadingsAction(a) {
  if (a?.kind === 'about-link') return exact(a,'kind','link') && ['author','website'].includes(a.link);
  return exact(a,'kind') && ['stats-open','stats-show','subscriptions-show','subscriptions-expand','subscriptions-collapse','about-open'].includes(a.kind);
}
export function parseReadingsArgs(noun,args) {
  const words = [...args]; const json = words.at(-1) === '--json'; if (json) words.pop();
  const action = words.length === 1 ? {kind:`${noun}-${words[0]}`} : noun === 'about' && words.length === 2 && words[0] === 'link' ? {kind:'about-link',link:words[1]} : null;
  if (!isReadingsAction(action)) throw Error('Use stats open|show, subscriptions show|expand|collapse, or about open|link author|website.');
  return {action,json};
}
export function isReadingsReceipt(r) {
  if (!r || !statuses.includes(r.status)) return false;
  const {status,result,...a} = r;
  if (!isReadingsAction(a)) return false;
  if (status === 'pending' && a.kind === 'about-link' && result !== undefined) return exact(r,'kind','link','status','result') && result === 'handoff';
  if (status !== 'applied') return !Object.hasOwn(r,'result');
  if (a.kind === 'about-link') return false;
  if (a.kind === 'stats-show') return Object.hasOwn(r,'result') && stats(result);
  if (a.kind.startsWith('subscriptions-')) return Object.hasOwn(r,'result') && subscriptions(result) && (a.kind === 'subscriptions-show' || result.expanded === (a.kind === 'subscriptions-expand'));
  return !Object.hasOwn(r,'result');
}
export function matchesReadingsReceipt(a,r) {
  return isReadingsAction(a) && isReadingsReceipt(r) && a.kind === r.kind && a.link === r.link;
}
export const observedPlan = value => typeof value === 'string' && plans.includes(value.toLowerCase()) ? value.toLowerCase() : null;
