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
const fields = ['tab', 'project', 'section', 'item'];
function destination(v) {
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
  return shape(v, ['tab'], ['project', 'section', 'item']) && destination(v)
    && (v.tab === 'work' ? own(v, 'project') : !own(v, 'project'))
    && (v.section !== 'hold' || own(v, 'item'));
}
export function matchesWorkReceipt(action, receipt) {
  return isUiDriveWorkAction(action) && isWorkReceipt(receipt) && receipt.tab === (action.tab ?? 'work')
    && (!own(action, 'project') || receipt.project === action.project) && receipt.section === action.section
    && (action.section === 'hold' && !own(action, 'item') || receipt.item === action.item);
}
export function workOverlay(section) {
  return section === 'discovery' ? 'detail-discover' : section === 'new-project' ? 'detail-new-project' : section === 'queue' ? 'detail-queue' : section === 'workload' || section === 'hold' ? 'detail-workload' : null;
}
/** No ordinary observation can carry this evidence. Even on the Work sheet only the
 * exact requested selection and sole expected overlay are exported; no text, labels or values. */
export function isUiDriveWorkView(v) {
  if (!shape(v, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'work'])
      || v.screen !== 'work' || v.visible !== true || !Number.isSafeInteger(v.revision) || v.revision < 0
      || v.focus !== null || v.selection !== null || !isWorkReceipt(v.work)) return false;
  const overlay = workOverlay(v.work.section);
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
    const field = ({ '--tab': 'tab', '--project': 'project', '--section': 'section', '--item': 'item' })[flag];
    if (!field || !fields.includes(field) || own(action, field) || typeof args[i + 1] !== 'string' || args[i + 1].startsWith('-')) invalid();
    action[field] = args[++i];
  }
  if (Object.keys(action).length === 1) return { action: { kind: 'open', screen: 'work' }, json };
  if (!isUiDriveWorkAction(action)) invalid();
  return { action, json };
}
