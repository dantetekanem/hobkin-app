// References name controls on this instance of the mounted YOLO page. They are not links or commands.
const exact = (v, fields) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v,k));
const text = (v, max) => typeof v === 'string' && v.trim().length > 0 && v.length <= max && !/[\p{Cc}\p{Cf}]/u.test(v);
const ref = v => typeof v === 'string' && /^yolo:[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(v);
const slug = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length === 60);
const scope = v => v === null || slug(v);
const screens = Object.freeze({project:'project',report:'reports',review:'review',rating:'review',work:'work',action:'actions'});

export function isYoloChoiceAction(v) {
  return v?.kind === 'open-yolo' && scope(v.project) &&
    (exact(v,['kind','project','inspect']) && v.inspect === true || exact(v,['kind','project','follow']) && ref(v.follow));
}
export function yoloChoiceScreen(kind, effect) {
  if (effect === 'handoff' && ['pr','remediation','review','rating'].includes(kind)) return 'yolo';
  return effect === 'navigate' && Object.hasOwn(screens,kind) ? screens[kind] : null;
}
function targetOf(kind, value) {
  if (!text(value,384)) return false;
  if (kind === 'pr') {
    try {
      const url = new URL(value);
      return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.href === value &&
        /^\/(?:[a-zA-Z0-9._~-]+\/)*pull\/[1-9][0-9]*\/?$/.test(url.pathname);
    } catch { return false; }
  }
  if (kind === 'project') return slug(value);
  return /^[a-zA-Z0-9][a-zA-Z0-9._:/-]*$/.test(value) && !value.includes('://');
}
export function isYoloTarget(v) {
  return exact(v,['ref','kind','label','target','effect']) && ref(v.ref) && text(v.label,160) &&
    targetOf(v.kind,v.target) && yoloChoiceScreen(v.kind,v.effect) !== null;
}
export function isYoloTrust(v) {
  if (!exact(v,['key','value','unit'])) return false;
  if (v.key === 'by-itself') return v.unit === 'share' && (v.value === null || Number.isFinite(v.value) && v.value >= 0 && v.value <= 1);
  return ['regressed','held'].includes(v.key) && v.unit === 'count' && (v.value === null || Number.isSafeInteger(v.value) && v.value >= 0);
}
const count = v => Number.isSafeInteger(v) && v >= 0;
const day = v => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0,10) === v;
export function isYoloGatesNow(v) {
  return exact(v,['finished','rated','free','waiting']) && [v.finished,v.rated,v.free,v.waiting].every(count) &&
    v.rated <= v.finished && v.free <= v.finished && v.waiting === v.finished - v.free;
}
export function isYoloDailyMerges(v) {
  if (exact(v,['status'])) return ['loading','no-data'].includes(v.status);
  return exact(v,['status','days']) && v.status === 'ready' && Array.isArray(v.days) && v.days.length <= 30 &&
    v.days.every((entry,i) => exact(entry,['day','count']) && day(entry.day) && count(entry.count) && (!i || v.days[i-1].day < entry.day));
}
function isYoloCharts(v) {
  return (exact(v,['gatesNow']) || exact(v,['mergedByItselfByDay']) || exact(v,['gatesNow','mergedByItselfByDay'])) &&
    (!Object.hasOwn(v,'gatesNow') || isYoloGatesNow(v.gatesNow)) && (!Object.hasOwn(v,'mergedByItselfByDay') || isYoloDailyMerges(v.mergedByItselfByDay));
}
export function isYoloChoiceReceipt(r, screen) {
  if (!r || !scope(r.project)) return false;
  if (exact(r,['project','inspect','trust','targets']) || exact(r,['project','inspect','trust','targets','charts']) && isYoloCharts(r.charts)) return screen === 'yolo' && r.inspect === true &&
    Array.isArray(r.trust) && r.trust.length <= 3 && r.trust.every(isYoloTrust) && new Set(r.trust.map(v=>v.key)).size === r.trust.length &&
    Array.isArray(r.targets) && r.targets.length <= 64 && r.targets.every(isYoloTarget) && new Set(r.targets.map(v=>v.ref)).size === r.targets.length;
  if (!exact(r,['project','follow','kind','target','status','screen']) || !ref(r.follow) || !targetOf(r.kind,r.target) || r.screen !== screen) return false;
  const effect = r.status === 'opened' ? 'navigate' : r.status === 'awaiting-user' ? 'handoff' : null;
  return effect !== null && typeof screen === 'string' && screen === yoloChoiceScreen(r.kind,effect);
}
