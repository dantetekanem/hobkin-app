import { randomUUID } from 'node:crypto';

/** In-memory host authority only; adapters own session launch and confirmed teardown. */
export function createOwnedAgents({ adapter, maxRunning = 4, maxQueued = 8, maxDepth = 3, maxDescendants = 32 }) {
  for (const limit of [maxRunning, maxQueued, maxDepth, maxDescendants]) {
    if (!Number.isSafeInteger(limit) || limit < 1) throw Error('Invalid owned-agent limit');
  }
  if (typeof adapter?.start !== 'function') throw Error('Owned adapter required');
  const briefs = new Map();
  const nodes = new Map(), handles = new Map(), stops = new Map(), forces = new Map();
  const childrenByRoot = new Map(), rootOrder = new Map(), activeCountByRoot = new Map();
  const rootsWithChildren = [], rootsWithChildrenSet = new Set();
  const queuedNodes = new Set();
  let nextRootOrder = 0, occupiedCount = 0;
  const isOccupiedStatus = status => status === 'running' || status === 'cancelling' || status === 'unknown';
  const isActiveStatus = status => status === 'queued' || isOccupiedStatus(status);
  const occupied = node => !node.root && isOccupiedStatus(node.status);
  const snapshot = node => ({ ...node });
  function setStatus(node, status) {
    if (node.status === status) return;
    if (!node.root) {
      const wasOccupied = isOccupiedStatus(node.status);
      const willBeOccupied = isOccupiedStatus(status);
      if (wasOccupied !== willBeOccupied) occupiedCount += willBeOccupied ? 1 : -1;
      if (node.status === 'queued') queuedNodes.delete(node);
      else if (status === 'queued') queuedNodes.add(node);
      const wasActive = isActiveStatus(node.status);
      const willBeActive = isActiveStatus(status);
      if (wasActive !== willBeActive) {
        activeCountByRoot.set(node.rootId, (activeCountByRoot.get(node.rootId) ?? 0) + (willBeActive ? 1 : -1));
      }
    }
    node.status = status;
  }
  function recordRootWithChild(rootId) {
    if (rootsWithChildrenSet.has(rootId)) return;
    rootsWithChildrenSet.add(rootId);
    const order = rootOrder.get(rootId);
    let i = rootsWithChildren.length;
    while (i > 0 && rootOrder.get(rootsWithChildren[i - 1]) > order) i -= 1;
    rootsWithChildren.splice(i, 0, rootId);
  }
  function get(id) {
    const node = nodes.get(id);
    if (!node) throw Error('Unknown owned identity');
    return node;
  }
  function isWithin(scopeId, node) {
    for (let cursor = node; cursor; cursor = nodes.get(cursor.parentId)) {
      if (cursor.id === scopeId) return true;
    }
    return false;
  }
  function within(scopeId, node) {
    get(scopeId);
    return isWithin(scopeId, node);
  }
  function scoped(scopeId, id) {
    const node = get(id);
    if (!within(scopeId, node)) throw Error('Identity outside owned scope');
    return node;
  }
  function branchOf(target) {
    const descendants = childrenByRoot.get(target.rootId) ?? [];
    if (target.root) return [target, ...descendants];
    const result = [];
    for (const node of descendants) {
      if (isWithin(target.id, node)) result.push(node);
    }
    return result;
  }
  function settle(node, status, report, confirmed = false) {
    if (node.status !== 'running' && !(confirmed && occupied(node))) return;
    setStatus(node, status);
    if (status === 'completed') node.report = typeof report === 'string' ? report.slice(0, 8000) : '';
    handles.delete(node.id);
    drain();
  }
  function start(node) {
    setStatus(node, 'running');
    try {
      const brief = briefs.get(node.id);
      briefs.delete(node.id);
      const handle = adapter.start(Object.freeze(snapshot(node)), brief);
      if (!handle || typeof handle.cancel !== 'function' || typeof handle.result?.then !== 'function') throw Error('Invalid adapter handle');
      handles.set(node.id, handle);
      Promise.resolve(handle.result).then(report => settle(node, 'completed', report), error => {
        if (error?.cleanupUnknown) { if (occupied(node)) setStatus(node, 'unknown'); return; }
        if (error?.closedStatus) settle(node, error.closedStatus, '', true);
        else settle(node, 'failed');
      });
    } catch {
      settle(node, 'failed');
    }
  }
  function drain() {
    for (const node of queuedNodes) {
      if (occupiedCount >= maxRunning) break;
      if (node.status === 'queued') start(node);
    }
  }
  function registerRoot({ id, allowHelpers = false }) {
    if (typeof id !== 'string' || !id || id.length > 200 || nodes.has(id)) throw Error('Invalid or duplicate root identity');
    nodes.set(id, { id, parentId: null, rootId: id, depth: 0, status: 'running', allowHelpers: allowHelpers === true, root: true });
    childrenByRoot.set(id, []);
    rootOrder.set(id, nextRootOrder++);
    activeCountByRoot.set(id, 0);
    return snapshot(get(id));
  }
  function spawn(parentId, { name, allowHelpers = true, brief, machine }) {
    const parent = get(parentId);
    if (parent.status !== 'running') throw Error('Parent is not active');
    if (!parent.allowHelpers) throw Error('Direction prohibits helpers');
    if (typeof name !== 'string' || !name.trim() || name.length > 120 || typeof allowHelpers !== 'boolean') throw Error('Invalid owned-agent name or direction');
    if (parent.depth >= maxDepth) throw Error('Owned-agent depth exceeded');
    const rootChildren = childrenByRoot.get(parent.rootId);
    if (rootChildren.length >= maxDescendants) throw Error('Owned descendant limit exceeded');
    if (occupiedCount >= maxRunning && queuedNodes.size >= maxQueued) throw Error('Owned capacity exceeded');
    const node = { id: randomUUID(), parentId, rootId: parent.rootId, depth: parent.depth + 1, name: name.trim(), ...(machine !== undefined ? { machine } : {}), allowHelpers, status: 'queued' };
    if (brief !== undefined) briefs.set(node.id, brief);
    nodes.set(node.id, node);
    rootChildren.push(node);
    recordRootWithChild(parent.rootId);
    queuedNodes.add(node);
    activeCountByRoot.set(parent.rootId, (activeCountByRoot.get(parent.rootId) ?? 0) + 1);
    drain();
    return snapshot(node);
  }
  function list(scopeId) {
    const scope = get(scopeId);
    const descendants = childrenByRoot.get(scope.rootId);
    if (!descendants || descendants.length === 0) return [];
    if (scope.root) return descendants.map(snapshot);
    const result = [];
    for (const node of descendants) {
      if (node.id !== scopeId && isWithin(scopeId, node)) result.push(snapshot(node));
    }
    return result;
  }
  function listAll() {
    const result = [];
    for (const rootId of rootsWithChildren) {
      for (const node of childrenByRoot.get(rootId)) result.push(snapshot(node));
    }
    return result;
  }
  function listActive() {
    if (occupiedCount === 0 && queuedNodes.size === 0) return [];
    const result = [];
    for (const rootId of rootsWithChildren) {
      if ((activeCountByRoot.get(rootId) ?? 0) === 0) continue;
      for (const node of childrenByRoot.get(rootId)) {
        if (isActiveStatus(node.status)) result.push(snapshot(node));
      }
    }
    return result;
  }
  function recordStop(node, receipt) {
    if (!occupied(node)) return;
    setStatus(node, receipt === true ? 'cancelled'
      : ['cancelled', 'completed', 'failed'].includes(receipt?.closedStatus) ? receipt.closedStatus : 'unknown');
    if (node.status !== 'unknown') handles.delete(node.id);
  }
  async function cancel(scopeId, id) {
    const target = scoped(scopeId, id);
    const branch = branchOf(target);
    // Freeze admission and the queue before any asynchronous teardown can release capacity.
    for (const node of branch) {
      if (node.status === 'queued' || (node.root && node.status === 'running')) { briefs.delete(node.id); setStatus(node, 'cancelled'); }
      else if (node.status === 'running') setStatus(node, 'cancelling');
    }
    await Promise.all(branch.map(async node => {
      if (node.status !== 'cancelling') return;
      if (!stops.has(node.id)) stops.set(node.id, (async () => {
        let confirmed = false;
        try { confirmed = await handles.get(node.id)?.cancel(); } catch { /* Retain custody. */ }
        recordStop(node, confirmed);
      })());
      await stops.get(node.id);
    }));
    drain();
    return { id, confirmed: branch.every(node => !['unknown', 'cancelling'].includes(node.status)), agents: branch.map(snapshot) };
  }
  async function force(scopeId, id) {
    const target = scoped(scopeId, id);
    const branch = branchOf(target);
    for (const node of branch) {
      if (node.status === 'queued' || (node.root && node.status === 'running')) {
        briefs.delete(node.id);
        setStatus(node, 'cancelled');
      } else if (occupied(node)) {
        setStatus(node, 'cancelling');
      }
    }
    // Invoke every captured member before awaiting any receipt; ordinary stops may never return.
    const receipts = branch.filter(occupied).map(node => {
      if (!forces.has(node.id)) {
        let receipt;
        try {
          receipt = handles.get(node.id)?.force?.();
        } catch { receipt = false; }
        forces.set(node.id, Promise.resolve(receipt).catch(() => false)
          .then(receipt => recordStop(node, receipt))
          .finally(() => { forces.delete(node.id); }));
      }
      return forces.get(node.id);
    });
    await Promise.all(receipts);
    drain();
    return {
      id,
      confirmed: branch.every(node => !occupied(node)),
      agents: branch.map(snapshot),
      cleanupScope: 'captured-rpc-children',
      detachedCleanup: 'unknown',
    };
  }
  // Roots consume no child capacity, including when several host runs share this tree.
  return {
    registerRoot,
    spawn,
    list,
    listAll,
    listActive,
    occupiedCount: () => occupiedCount,
    status: (scopeId, id) => snapshot(scoped(scopeId, id)),
    cancel,
    force,
  };
}
