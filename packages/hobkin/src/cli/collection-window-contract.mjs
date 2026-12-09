// Closed v1 destinations: a manifest, a reviewed iframe or an arbitrary command ID cannot extend navigation authority.
const destinations = [
  ['github', 'github', 'github.pulls.v1'],
  ['github', 'github', 'github.issues.v1'],
];
const fields = ['integration', 'screen', 'collection', 'project', 'order'];
const exact = (value, keys) => !!value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const admitted = v => destinations.some(([integration, screen, collection]) => integration === v.integration && screen === v.screen && collection === v.collection)
  && (v.order === 'newest' || v.order === 'oldest') && (v.project === null || typeof v.project === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(v.project) && !/\s/.test(v.project));
export const isCollectionAction = v => exact(v, ['kind', ...fields]) && v.kind === 'open-collection' && admitted(v);
export const matchesCollectionReceipt = (action, receipt) => isCollectionAction(action) && exact(receipt, fields) && fields.every(key => receipt[key] === action[key]);
export const isCollectionView = v => exact(v, ['screen','revision','visible','focus','overlay','selection','overlayStack','collection'])
  && v.screen === 'integration-screen' && Number.isSafeInteger(v.revision) && v.revision >= 0 && v.visible === true
  && v.focus === null && v.overlay === null && v.selection === null && Array.isArray(v.overlayStack) && v.overlayStack.length === 0
  && exact(v.collection, fields) && admitted(v.collection);
