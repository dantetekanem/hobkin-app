/** A path is only a name to match against an exposed native file link, never a host read request. */
export const filePath = value => typeof value === 'string' && value.length <= 2048 && /^(?:\/(?!\/)|~\/).+/.test(value) && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
const record = value => value && typeof value === 'object' && !Array.isArray(value);
const shape = (value, fields) => record(value) && Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value, key));
export function isFileWindowAction(value) {
  return shape(value, ['kind', 'path', 'system']) && value.kind === 'open-file' && filePath(value.path) && typeof value.system === 'boolean';
}
/** Only request-local metadata, never bytes, text, errors, or image URLs. */
export function isFileWindowView(view) {
  if (!shape(view, ['screen','revision','visible','focus','overlay','selection','file']) || view.visible !== true || !Number.isSafeInteger(view.revision) || view.revision < 0 || !/^[\w.:-]{1,128}$/.test(view.screen) || view.selection !== null || !(view.focus === null || /^(overlay|chat|screen|agent-chat|agents|canvas|menu)$/.test(view.focus))) return false;
  const file = view.file;
  if (!shape(file, ['path','status','ref']) || !filePath(file.path) || !(file.ref === null || (typeof file.ref === 'string' && /^[!-~]{1,256}$/.test(file.ref)))) return false;
  return ['text','image','refused','broken'].includes(file.status) ? view.overlay === 'dialog' : file.status === 'closed' && view.overlay === null && file.ref === null;
}
export function matchesFileWindow(action, view) {
  if (!isFileWindowView(view)) return false;
  const file = view.file;
  if (isFileWindowAction(action)) return !action.system && file.ref === null && file.path === action.path && file.status !== 'closed';
  if (action.kind === 'click') return file.ref === action.ref && file.status !== 'closed';
  return action.kind === 'shell' && ['back','leave'].includes(action.op) && file.status === 'closed';
}

const linkKinds = ['report','agent','review','system-file','chrome','web','mail','slack'];
const typedId = value => typeof value === 'string' && value.length >= 1 && value.length <= 256 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
export function isLinkWindowView(view) {
  if (!shape(view,['screen','revision','visible','focus','overlay','selection','link']) || view.visible !== true || !Number.isSafeInteger(view.revision) || view.revision < 0 || !/^[\w.:-]{1,128}$/.test(view.screen) || view.selection !== null || !(view.focus === null || /^(overlay|chat|screen|agent-chat|agents|canvas|menu)$/.test(view.focus))) return false;
  const link = view.link;
  if (!shape(link,['kind','target','status','ref']) || !linkKinds.includes(link.kind) || !(link.ref === null || (typeof link.ref === 'string' && /^[!-~]{1,256}$/.test(link.ref)))) return false;
  const local = ['system-file','chrome'].includes(link.kind), destination = ['report','agent','review'].includes(link.kind);
  if (local ? !filePath(link.target) : destination ? !typedId(link.target) : link.target !== null) return false;
  if (link.status === 'landed') return link.ref !== null && view.overlay === null && (link.kind === 'report' ? view.screen === 'reports' : link.kind === 'agent' && view.screen === 'agent');
  if (link.kind === 'report' || link.kind === 'agent') return false;
  return link.status === 'handoff' ? view.overlay === 'dialog' && (link.ref !== null || local) : link.status === 'closed' && view.overlay === null && link.ref === null;
}
export function matchesLinkWindow(action, view) {
  if (!isLinkWindowView(view)) return false;
  const link = view.link;
  if (isFileWindowAction(action)) return action.system && link.kind === 'system-file' && link.target === action.path && link.ref === null && link.status === 'handoff' || !action.system && link.kind === 'chrome' && link.target === action.path && link.ref === null && link.status === 'handoff';
  if (action.kind === 'click') return link.ref === action.ref && link.status !== 'closed';
  return action.kind === 'shell' && ['back','leave'].includes(action.op) && link.status === 'closed';
}
