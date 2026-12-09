// A terminal planning proposal only; this never conveys permission to dispatch.
const candidatePathIsAbsolute = path => typeof path === 'string' && (path.startsWith('/') || path.startsWith('\\') || /^[a-zA-Z]:[\\/]/.test(path));
export function experimentRequest(text, isAbsolutePath = candidatePathIsAbsolute) {
  if (typeof text !== 'string' || text.length > 262144 || (text.match(/```hobkin-experiment\b/g) ?? []).length !== 1) return null;
  const block = /(?:^|\n)```hobkin-experiment\r?\n([^\r\n]+)\r?\n```\s*$/.exec(text);
  if (!block || (text.slice(0, block.index).match(/^\s*```[^\n]*$/gm) ?? []).length % 2) return null;
  let request;
  try { request = JSON.parse(block[1]); } catch { throw Error('Invalid experiment request.'); }
  if (!request || typeof request !== 'object' || Object.keys(request).some(k => !['project', 'task', 'worktree'].includes(k))
    || typeof request.project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,79}$/.test(request.project)
    || typeof request.task !== 'string' || !request.task.trim() || request.task.length > 8192 || request.task.trimStart().startsWith('/')
    || /[\x00-\x08\x0b-\x1f\x7f\u202a-\u202e\u2066-\u2069]/.test(request.task)
    || ('worktree' in request && (typeof request.worktree !== 'string' || !isAbsolutePath(request.worktree)))) throw Error('Invalid experiment request.');
  return request;
}
