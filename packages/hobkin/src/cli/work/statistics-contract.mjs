export const STATISTICS_FIELDS = Object.freeze(['days', 'chart', 'from', 'to', 'project', 'item', 'follow', 'return']);
export const STATISTICS_CHARTS = Object.freeze(['merged', 'first-pass', 'waiting', 'start-to-merge', 'ai-reviews', 'proofs', 'tokens', 'projects']);
export const LISTED_CHARTS = Object.freeze(['merged', 'first-pass', 'waiting', 'start-to-merge']);
const own = (v,k) => Object.hasOwn(v,k);
export const validDay = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().startsWith(v+'T');
const project = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length === 60);
const item = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v);
export function isStatisticsDestination(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v) || v.tab !== 'statistics' || own(v,'kind') && v.kind !== 'open-work' || Object.keys(v).some(k => !['kind','tab',...STATISTICS_FIELDS].includes(k))) return false;
  if (own(v,'days') && ![7,30,90].includes(v.days)) return false;
  if (own(v,'chart') && !STATISTICS_CHARTS.includes(v.chart)) return false;
  if (own(v,'from') !== own(v,'to') || own(v,'from') && (!validDay(v.from) || !validDay(v.to) || v.from > v.to || !['merged','first-pass','ai-reviews','proofs','tokens'].includes(v.chart))) return false;
  if (own(v,'project') && (!project(v.project) || !['projects',...LISTED_CHARTS].includes(v.chart))) return false;
  if (own(v,'item') && (!LISTED_CHARTS.includes(v.chart) || !v.project || !item(v.item))) return false;
  if (own(v,'follow') && own(v,'return')) return false;
  if ((own(v,'follow') || own(v,'return')) && ((v.follow ?? v.return) !== true || !(v.chart === 'ai-reviews' || v.chart === 'projects' && v.project || LISTED_CHARTS.includes(v.chart) && v.project && v.item))) return false;
  // The native list is all projects, with an exact row optionally focused.
  if (v.project && LISTED_CHARTS.includes(v.chart) && !v.item) return false;
  return true;
}
// On follow, the chart/range/row describes the verified origin of the native
// link, not a selection on the destination project or a filter of AI Reviews.
export function isStatisticsReceipt(v) { return isStatisticsDestination(v) && !own(v,'kind') && own(v,'days'); }
export function matchesStatisticsReceipt(action, receipt) {
  return isStatisticsDestination(action) && isStatisticsReceipt(receipt) && STATISTICS_FIELDS.every(k => k === 'days' && !own(action,k) || action[k] === receipt[k]);
}
export const statisticsOverlay = v => !v?.follow && LISTED_CHARTS.includes(v?.chart) ? 'detail-decided' : null;
