const keys = (v, ...fields) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every(k => Object.hasOwn(v, k));
const run = v => typeof v === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,195}$/.test(v);
const project = v => typeof v === 'string' && /^[a-z0-9][a-z0-9_-]{0,79}$/.test(v);
const candidatePathIsAbsolute = v => typeof v === 'string' && (v.startsWith('/') || v.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(v));
const path = (v, isAbsolutePath = candidatePathIsAbsolute) => typeof v === 'string' && isAbsolutePath(v) && v.length > 1 && v.length <= 4096 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
export const experimentGoal = v => typeof v === 'string' && !!v.trim() && v.length <= 8192 && !v.trimStart().startsWith('/') && !/[\x00-\x08\x0b-\x1f\x7f-\x9f\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
export function isExperimentStartAction(v, isAbsolutePath = candidatePathIsAbsolute) {
  return v?.kind === 'chat-window' && v.op === 'experiment-handoff' && typeof v.target === 'string' && /^durable:[a-f0-9]{8}$/.test(v.target) && run(v.fromRun) && project(v.project) && experimentGoal(v.task) &&
    (keys(v,'kind','op','target','fromRun','project','task') || keys(v,'kind','op','target','fromRun','project','task','worktree') && path(v.worktree, isAbsolutePath));
}
export function isExperimentReceipt(v) {
  return keys(v,'fromRun','project','cwd','revision') && run(v.fromRun) && project(v.project) && path(v.cwd) && typeof v.revision === 'string' && /^[a-f0-9]{40}(?:[a-f0-9]{24})?$/.test(v.revision);
}
export const matchesExperimentReceipt = (action, receipt) => isExperimentStartAction(action) && isExperimentReceipt(receipt) && action.project === receipt.project && action.fromRun === receipt.fromRun && (!action.worktree || action.worktree === receipt.cwd);
