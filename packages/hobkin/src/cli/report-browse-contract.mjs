import { isReportWindowId } from './report-window-contract.mjs';
const shape = (v, ...keys) => !!v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(key => Object.hasOwn(v, key));
const kinds = ['all','scheduled','done','catch-up'];
const kind = v => kinds.includes(v);
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 256 && !/[\x00-\x1f\x7f]/.test(v);
const count = v => Number.isSafeInteger(v) && v >= 0;
const fold = v => count(v) && v > 0 && v <= 10000;
export function isBrowseReportsAction(v) {
  if (v?.kind !== 'report-browse') return false;
  if (['list','unread','clear-category','clear-title','clear-routine','clear-unread','more'].includes(v.op)) return shape(v,'kind','op');
  if (['kind','category','title'].includes(v.op)) return shape(v,'kind','op','value') && (v.op === 'kind' ? kind(v.value) : text(v.value));
  if (['reader','newer','older','close','discuss','routine'].includes(v.op)) return shape(v,'kind','op','id') && (v.op === 'routine' ? text(v.id) : isReportWindowId(v.id));
  return v.op === 'fold' && shape(v,'kind','op','id','fold') && isReportWindowId(v.id) && fold(v.fold);
}
export function matchesBrowseReports(action, view) {
  if (!isBrowseReportsAction(action) || !isBrowseReportsView(view)) return false;
  const r = view.reportBrowse;
  switch (action.op) {
    case 'kind': return r.kind === action.value;
    case 'category': return r.category === action.value;
    case 'title': return r.title === action.value;
    case 'unread': return r.unread;
    case 'clear-category': return r.category === null;
    case 'clear-title': return r.title === '';
    case 'clear-unread': return !r.unread;
    case 'clear-routine': return r.routine === null;
    case 'routine': return r.routine === action.id;
    case 'close': return r.selected === null;
    case 'discuss': return r.selected === action.id && r.reader?.discussed === true;
    case 'reader': case 'fold': return r.selected === action.id && !!r.reader && (action.op !== 'fold' || r.reader.folds.some(f => f.index === action.fold));
    case 'newer': case 'older': return r.selected !== null && r.selected !== action.id && !!r.reader;
    default: return true;
  }
}
export function isBrowseReportsView(v) {
  if (!shape(v,'screen','revision','visible','focus','overlay','selection','overlayStack','reportBrowse') || v.screen !== 'reports' || !count(v.revision) || v.visible !== true || v.focus !== null || v.overlay !== null || v.selection !== null || !Array.isArray(v.overlayStack) || v.overlayStack.length) return false;
  const r = v.reportBrowse;
  if (!shape(r,'kind','category','routine','title','unread','counts','categories','rows','remaining','selected','reader') || !kind(r.kind) || !(r.category === null || r.kind === 'scheduled' && text(r.category)) || !(r.routine === null || text(r.routine)) || typeof r.title !== 'string' || r.title.length > 256 || typeof r.unread !== 'boolean' || !shape(r.counts,...kinds) || !Object.values(r.counts).every(count) || !Array.isArray(r.categories) || !r.categories.every(c => shape(c,'value','count') && text(c.value) && count(c.count)) || !Array.isArray(r.rows) || !r.rows.every(isReportWindowId) || new Set(r.rows).size !== r.rows.length || !count(r.remaining) || r.rows.length + r.remaining !== r.counts[r.kind] || !(r.selected === null || isReportWindowId(r.selected))) return false;
  if (r.reader === null) return r.selected === null;
  const d = r.reader;
  return r.selected !== null && shape(d,'shortAvailable','short','full','newer','older','discussed','folds') && ['shortAvailable','short','full','newer','older','discussed'].every(key => typeof d[key] === 'boolean') && Array.isArray(d.folds) && d.folds.every((f,i) => shape(f,'index','label','open') && f.index === i+1 && typeof f.label === 'string' && typeof f.open === 'boolean');
}
