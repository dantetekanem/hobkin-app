import { finishedActions } from './finished-actions-access.mjs';
import { isStatisticsDestination, isStatisticsReceipt, matchesStatisticsReceipt, statisticsOverlay, STATISTICS_FIELDS } from './statistics-contract.mjs';
// Pure, closed grammar shared by CLI, host and the mounted Work window. No dispatch or I/O.
export const WORK_TABS = Object.freeze(['work', 'reviews', 'statistics']);
export const WORK_SECTIONS = Object.freeze(['working', 'queue', 'finished', 'workload', 'allowance', 'hold', 'discovery', 'new-project']);
export const WORK_LOAD_ROWS = Object.freeze(['agents', 'autoPick', 'changesADay', 'dailyTokens', 'hours', 'shipFirst', 'reviewOnFinish', 'reviewPulls']);
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const own = (v, key) => Object.hasOwn(v, key);
const shape = (v, required, optional = []) => record(v) && required.every(key => own(v, key)) && Object.keys(v).every(key => required.includes(key) || optional.includes(key));
// slugOf truncates at 60, so even a trailing hyphen can be canonical at that length.
const slug = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && !/\s/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length === 60);
const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v) && !/\s/.test(v);
const timestamp = v => typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(v) && Number.isFinite(Date.parse(v)) && new Date(v).toISOString() === v;
const queueKey = v => {
  if (v === 'discover') return true;
  const [kind, project, item, ...rest] = v.split(':');
  if (!slug(project) || rest.length) return false;
  return kind === 'item' ? id(item) : ['look', 'study', 'machines', 'ideas', 'watch', 'signals', 'guide'].includes(kind) && item === undefined;
};
const changeKey = v => { const [project, item, ...rest] = v.split(':'); return slug(project) && id(item) && !rest.length; };
const fields = ['tab', 'project', 'section', 'item', 'part', 'head', 'order', 'verb', 'version', 'expires', 'run', 'draft', ...STATISTICS_FIELDS.filter(key => !['project', 'item'].includes(key))];
const hasStats = v => v.tab === 'statistics' && STATISTICS_FIELDS.some(key => own(v,key));
const orders = ['easiest','priority','grade','oldest','smallest'];
function destination(v) {
  if (hasStats(v)) return isStatisticsDestination(v);
  if (STATISTICS_FIELDS.some(key => !['project','item'].includes(key) && own(v,key))) return false;
  if (own(v,'part') && (v.section !== 'finished' || !v.item || !['summary','details','try-it','action','proof','review','pr'].includes(v.part))) return false;
  if (own(v,'head') && (v.section !== 'finished' || !v.item || typeof v.head !== 'string' || !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(v.head))) return false;
  const action = v.part === 'action';
  if (action ? !v.head || !finishedActions.includes(v.verb) || typeof v.version !== 'string' || !/^[0-9a-f]{64}$/.test(v.version) || !Number.isSafeInteger(v.expires) || v.expires < 1 : ['verb','version','expires'].some(k => own(v,k))) return false;
  if (own(v,'draft') && (!action || !['reply','ask-changes'].includes(v.verb) || typeof v.draft !== 'string' || v.draft.length > 2048 || !v.draft.trim() || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v.draft))) return false;
  if (v.part === 'proof' ? !v.head || !id(v.run) : own(v,'run')) return false;
  if (['review','pr'].includes(v.part) && !v.head) return false;
  if (own(v,'order') && (v.section !== 'finished' || !orders.includes(v.order))) return false;
  if (own(v, 'tab') && !WORK_TABS.includes(v.tab)) return false;
  if (own(v, 'project') && v.project !== null && !slug(v.project)) return false;
  if (own(v, 'section') && !WORK_SECTIONS.includes(v.section)) return false;
  if ((own(v, 'project') || own(v, 'section')) && (v.tab ?? 'work') !== 'work') return false;
  if (!own(v, 'item')) return v.section !== 'allowance';
  if (typeof v.item !== 'string' || !v.section) return false;
  switch (v.section) {
    case 'discovery': return slug(v.item);
    case 'allowance': return timestamp(v.item);
    case 'workload': case 'hold': return WORK_LOAD_ROWS.includes(v.item);
    case 'working': return id(v.item) && !/^\d{4}-\d\d-\d\dT/.test(v.item);
    case 'queue': return queueKey(v.item) && (v.project == null || v.item.split(':')[1] === v.project);
    case 'finished': return changeKey(v.item) && (v.project == null || v.item.split(':')[0] === v.project);
    default: return false;
  }
}
export function isWorkDestination(v) {
  return shape(v, [], fields) && destination(v);
}
export function isUiDriveWorkAction(v) {
  return shape(v, ['kind'], fields) && v.kind === 'open-work' && Object.keys(v).length > 1 && destination(v);
}
export function isWorkReceipt(v) {
  if (record(v) && hasStats(v)) return isStatisticsReceipt(v);
  if (!record(v)) return false;
  const { destination: reached, menu, drafted, ...selector } = v;
  if (own(v,'draft') || own(v,'drafted') && (drafted !== true || menu !== 'inline')) return false;
  if (v.part === 'action' ? !['menu','inline'].includes(menu) || menu === 'inline' && !['reply','ask-changes'].includes(v.verb) || own(v,'destination') : own(v,'menu')) return false;
  if (v.part === 'proof' ? reached !== `proof:${v.run}` : v.part === 'review' ? reached !== `review:change:${v.item}` : v.part === 'pr' ? typeof reached !== 'string' || reached.length > 2048 || !/^https:\/\/[^\s\p{Cc}\p{Cf}]+$/u.test(reached) : own(v,'destination')) return false;
  return shape(selector, ['tab'], fields.filter(key=>key!=='tab')) && destination(selector)
    && (v.tab === 'work' ? own(v, 'project') : !own(v, 'project'))
    && (v.section !== 'hold' || own(v, 'item'));
}
export function matchesWorkReceipt(action, receipt) {
  if (record(action) && hasStats(action)) return isUiDriveWorkAction(action) && isWorkReceipt(receipt) && matchesStatisticsReceipt(action, receipt);
  return isUiDriveWorkAction(action) && isWorkReceipt(receipt) && !hasStats(receipt) && (action.part !== 'action' || receipt.expires > Date.now()) && ['verb','version','expires','run'].every(k => receipt[k] === action[k]) && !!action.draft === !!receipt.drafted && receipt.part === action.part && receipt.order === action.order && (!own(action,'head') || receipt.head === action.head) && receipt.tab === (action.tab ?? 'work')
    && (!own(action, 'project') || receipt.project === action.project) && receipt.section === action.section
    && (action.section === 'hold' && !own(action, 'item') || receipt.item === action.item);
}
export function workOverlay(section, receipt) {
  if (receipt && hasStats(receipt)) return statisticsOverlay(receipt);
  if (receipt?.part === 'action' && receipt.menu === 'menu') return 'menu';
  if (receipt?.part === 'try-it') return 'detail-try-it';
  if (section === 'discovery') return 'detail-discover';
  if (section === 'new-project') return 'detail-new-project';
  return section === 'queue' ? 'detail-queue' : section === 'workload' || section === 'hold' ? 'detail-workload' : null;
}
/** No ordinary observation can carry this evidence. Even on the Work sheet only the
 * exact requested selection and sole expected overlay are exported; no text, labels or values. */
export function isUiDriveWorkView(v) {
  if (!shape(v, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'work'], ['selectedEntity'])
      || v.visible !== true || !Number.isSafeInteger(v.revision) || v.revision < 0 || v.focus !== null || !isWorkReceipt(v.work)) return false;
  const entity = v.work.follow && v.work.project ? { kind:'project', id:v.work.project } : v.work.part === 'proof' ? {kind:'proof',id:v.work.run} : null;
  if (entity ? v.screen !== entity.kind || v.selection !== entity.id || !shape(v.selectedEntity,['kind','id']) || v.selectedEntity.kind !== entity.kind || v.selectedEntity.id !== entity.id : v.screen !== 'work' || v.selection !== null || own(v,'selectedEntity')) return false;
  const overlay = workOverlay(v.work.section, v.work);
  return v.overlay === overlay && Array.isArray(v.overlayStack) && (overlay === null ? v.overlayStack.length === 0 : v.overlayStack.length === 1 && v.overlayStack[0] === overlay);
}
export function projectWorkWindowView(action, view, token) {
  if (!isUiDriveWorkView(view) || !matchesWorkReceipt(action, view.work) || (typeof token === 'string' && token.length > 0 && JSON.stringify(view).includes(token))) throw Error('Invalid UI Work receipt from Hobkin host.');
  return view;
}
/** Call with just the arguments after `open work`, and after generic `--home` handling.
 * Returns the ordinary unscoped open action when no Work options were supplied. */
export function parseOpenWorkArgs(args) {
  const invalid = () => { throw Error('Invalid open work command. Run hobkin open --help.'); };
  const action = { kind: 'open-work' };
  let json = false;
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json' && !json) { json = true; continue; }
    if (flag === '--new-project') { if (own(action, 'section')) invalid(); action.section = 'new-project'; continue; }
    if (flag === '--all-projects') {
      if (own(action, 'project')) invalid();
      action.project = null;
      continue;
    }
    if ((flag === '--follow' || flag === '--return') && !own(action, flag.slice(2))) { action[flag.slice(2)] = true; continue; }
    const field = ({ '--tab': 'tab', '--project': 'project', '--section': 'section', '--item': 'item', '--part': 'part','--head':'head','--order':'order','--verb':'verb','--version':'version','--expires':'expires','--run':'run','--draft':'draft','--days':'days','--chart':'chart','--from':'from','--to':'to' })[flag];
    if (!field || !fields.includes(field) || own(action, field) || typeof args[i + 1] !== 'string' || field !== 'draft' && args[i + 1].startsWith('-')) invalid();
    const word = args[++i];
    action[field] = ['days','expires'].includes(field) && /^\d+$/.test(word) ? Number(word) : word;
  }
  if (action.part && !action.section) action.section = 'finished';
  if (Object.keys(action).length === 1) return { action: { kind: 'open', screen: 'work' }, json };
  if (!isUiDriveWorkAction(action)) invalid();
  return { action, json };
}
