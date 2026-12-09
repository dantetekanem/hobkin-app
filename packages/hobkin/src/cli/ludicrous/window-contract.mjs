// Closed, navigation-only Ludicrous window grammar shared by CLI, host and UI.
export const LUDICROUS_PHASES = Object.freeze(['planning', 'plan-ready', 'building', 'waiting', 'compiling', 'stopped', 'done']);
const sources = ['preflight', 'run'];
const fields = ['project', 'run', 'source', 'phase'];
const newProjectModes = ['open', 'cancel'];
const own = (v, key) => Object.hasOwn(v, key);
const shape = (v, required, optional = []) => v !== null && typeof v === 'object' && !Array.isArray(v) && required.every(key => own(v, key)) && Object.keys(v).every(key => required.includes(key) || optional.includes(key));
const slug = v => typeof v === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*-?$/.test(v) && !/\s/.test(v) && v.length <= 60 && (!v.endsWith('-') || v.length === 60);
const id = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(v) && !/\s/.test(v);
export function isLudicrousResult(v) {
  if (!shape(v, ['url', 'draft']) || typeof v.draft !== 'boolean' || typeof v.url !== 'string' || v.url.length > 2048 || /\s|[\p{Cc}\p{Cf}]/u.test(v.url)) return false;
  try { const u = new URL(v.url); return u.protocol === 'https:' && !u.username && !u.password && !u.search && !u.hash; } catch { return false; }
}
export function isUiDriveLudicrousAction(v) {
  return shape(v, ['kind'], [...fields, 'newProject']) && v.kind === 'open-ludicrous'
    && (!own(v, 'project') || slug(v.project)) && (!own(v, 'run') || id(v.run))
    && (!own(v, 'source') || sources.includes(v.source)) && (!own(v, 'phase') || LUDICROUS_PHASES.includes(v.phase))
    && (!own(v, 'newProject') || (newProjectModes.includes(v.newProject) && v.source !== 'run' && !own(v, 'run') && !own(v, 'phase')))
    && (v.source !== 'preflight' || (!own(v, 'run') && !own(v, 'phase')));
}
export function isLudicrousReceipt(v) {
  if (!shape(v, ['source', 'project'], ['run', 'phase', 'result', 'newProject'])) return false;
  if (v.source === 'preflight') return (v.project === null || slug(v.project)) && !own(v, 'run') && !own(v, 'phase') && !own(v, 'result') && (!own(v, 'newProject') || v.newProject === 'open' || v.newProject === 'cancelled');
  return v.source === 'run' && slug(v.project) && id(v.run) && LUDICROUS_PHASES.includes(v.phase) && !own(v, 'newProject')
    && (!own(v, 'result') || (['stopped', 'done'].includes(v.phase) && isLudicrousResult(v.result)));
}
export function matchesLudicrousReceipt(action, receipt) {
  if (!isUiDriveLudicrousAction(action) || !isLudicrousReceipt(receipt)) return false;
  if (!fields.every(field => !own(action, field) || action[field] === receipt[field])) return false;
  if (action.newProject === 'open') return receipt.newProject === 'open';
  if (action.newProject === 'cancel') return receipt.newProject === 'cancelled';
  return !own(receipt, 'newProject');
}
export function isUiDriveLudicrousView(v) {
  if (!shape(v, ['screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'ludicrous'])
    || v.screen !== 'ludicrous' || v.visible !== true || !Number.isSafeInteger(v.revision) || v.revision < 0
    || v.focus !== null || v.selection !== null || !Array.isArray(v.overlayStack) || !isLudicrousReceipt(v.ludicrous)) return false;
  if (v.ludicrous.newProject === 'open') return v.overlay === 'detail' && v.overlayStack.length === 1 && v.overlayStack[0] === 'detail-new-project';
  return v.overlay === null && !v.overlayStack.length;
}
export function projectLudicrousWindowView(action, view, token) {
  if (!isUiDriveLudicrousView(view) || !matchesLudicrousReceipt(action, view.ludicrous) || (typeof token === 'string' && token.length && JSON.stringify(view).includes(token))) throw Error('Invalid UI Ludicrous receipt from Hobkin host.');
  return view;
}
export function parseOpenLudicrousArgs(args) {
  const action = {kind: 'open-ludicrous'};
  let json = false, wantsNew = false, wantsCancel = false;
  const invalid = () => { throw Error('Invalid open ludicrous command. Run hobkin open --help.'); };
  for (let i = 0; i < args.length; i++) {
    const flag = args[i];
    if (flag === '--json' && !json) { json = true; continue; }
    if (flag === '--new-project' && !wantsNew) { wantsNew = true; continue; }
    if (flag === '--cancel' && !wantsCancel) { wantsCancel = true; continue; }
    const field = fields.find(name => `--${name}` === flag);
    if (!field || own(action, field) || typeof args[i + 1] !== 'string' || args[i + 1].startsWith('-')) invalid();
    action[field] = args[++i];
  }
  if (wantsCancel && !wantsNew) invalid();
  if (wantsNew) action.newProject = wantsCancel ? 'cancel' : 'open';
  if (!isUiDriveLudicrousAction(action)) invalid();
  return {action, json};
}
