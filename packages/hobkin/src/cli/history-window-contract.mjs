const MAIN = /^(?:main(?:-[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12})?|legacy-[\da-f]{64})\.jsonl$/i;
const AGENT = /^hobkin:[a-f0-9]{8}$/;
export const historyWindowId = value => typeof value === 'string' && (MAIN.test(value) || AGENT.test(value));
const keys = (value, ...names) => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === names.length && names.every(key => Object.hasOwn(value, key));
export const isHistoryWindowAction = a => keys(a, 'kind', 'op') && a.kind === 'history-window' && ['list', 'back'].includes(a.op) || keys(a, 'kind', 'op', 'id') && a.kind === 'history-window' && a.op === 'open' && historyWindowId(a.id);
export const isHistoryWindowView = v => keys(v, 'screen', 'revision', 'visible', 'focus', 'overlay', 'selection', 'overlayStack', 'history') && v.screen === 'history' && v.visible === true && v.focus === null && v.overlay === 'veil' && v.selection === null && Number.isSafeInteger(v.revision) && v.revision >= 0 && Array.isArray(v.overlayStack) && v.overlayStack.length === 1 && v.overlayStack[0] === 'veil' && keys(v.history, 'id') && (v.history.id === null || historyWindowId(v.history.id));
export const matchesHistoryWindow = (a, v) => isHistoryWindowAction(a) && isHistoryWindowView(v) && v.history.id === (a.op === 'open' ? a.id : null);
