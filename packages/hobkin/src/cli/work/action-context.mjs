import { nameOf } from './names.mjs';

/** Snapshot only a linked PR, never whichever PR happens to be on the current checkout. */
export function workActionContext(project, item = {}, units = []) {
  const { branch, pr } = item;
  const context = { project: nameOf(project) };
  if (branch) context.branch = branch;
  if (!pr) return context;
  const matched = units.find(unit => unit.kind === 'pr' && unit.url === pr && unit.branch === branch);
  try {
    const address = new URL(pr);
    const number = Number(/\/pull\/(\d+)\/?$/.exec(address.pathname)?.[1]);
    if (['http:', 'https:'].includes(address.protocol) && Number.isSafeInteger(number) && number > 0) {
      context.pullRequest = { number, url: pr, ...(matched?.title ? { title: matched.title } : {}) };
    }
  } catch { /* No verified PR address; the item's branch is still known. */ }
  return context;
}
