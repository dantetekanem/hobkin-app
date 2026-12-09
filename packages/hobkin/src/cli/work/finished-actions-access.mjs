// Exact selectors only; the host issues an expiring preview and native handoff.
export const finishedActions = Object.freeze(['merge', 'merge-pr', 'refresh-merge', 'review-again', 'reply', 'ask-changes', 'rebase', 'done', 'decline', 'close-without-merge']);
const id = value => typeof value === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/.test(value);
const head = value => typeof value === 'string' && /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(value);
const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
const note = value => typeof value === 'string' && value.length <= 2048 && !!value.trim() && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value);
export function validFinishedAction(request) {
  if (!request || typeof request !== 'object' || Array.isArray(request)) return false;
  const { v, action, project, item, head: revision, preview, generation } = request;
  const needsNote = action === 'reply' || action === 'ask-changes';
  return v === 1 && finishedActions.includes(action) && id(project) && id(item) && head(revision) && typeof preview === 'boolean'
    && (preview ? !Object.hasOwn(request, 'generation') : uuid(generation))
    && (needsNote ? note(request.note) : !Object.hasOwn(request, 'note'))
    && Object.keys(request).length === 6 + Number(needsNote) + Number(!preview);
}
export function parseFinishedAction(args) {
  const [action, project, item, revision, ...flags] = args;
  let previewOnly = false, words;
  for (let i = 0; i < flags.length; ++i) {
    if (flags[i] === '--preview' && !previewOnly) previewOnly = true;
    else if (flags[i] === '--note' && words === undefined && i + 1 < flags.length) words = flags[++i];
    else throw Error('Invalid finished action flags.');
  }
  const request = { v: 1, action, project, item, head: revision, preview: true, ...(words === undefined ? {} : { note: words }) };
  if (!validFinishedAction(request)) throw Error('Name the exact finished action, project, item and full head; reply and ask-changes require --note.');
  return { request, previewOnly };
}
export function finishedActionHandoff(request, version, expires, home) {
  if (!validFinishedAction(request) || !/^[a-f0-9]{64}$/.test(version) || !Number.isSafeInteger(expires) || expires < 1 || typeof home !== 'string' || !home || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(home)) throw Error('Invalid exact Work handoff.');
  const quoted = "'" + home.replaceAll("'", "'\"'\"'") + "'";
  return `hobkin open work --section finished --item ${request.project}:${request.item} --head ${request.head} --project ${request.project} --part action --verb ${request.action} --version ${version} --expires ${expires}${request.note === undefined ? "" : " --draft '" + request.note.replaceAll("'", "'\"'\"'") + "'"} --home ${quoted}`;
}
function receipt(body, request, ctx, prior = undefined) {
  if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length !== (request.preview ? 14 : 15) || body.ok !== true || body.home !== ctx.home || body.project !== request.project || body.item !== request.item || body.head !== request.head || body.action !== request.action || body.preview !== request.preview || (request.preview ? body.status !== 'preview' : body.status !== 'awaiting-user') || !uuid(body.generation) || prior !== undefined && (prior.generation !== body.generation || prior.version !== body.version || prior.expires !== body.expires || prior.label !== body.label || prior.effect !== body.effect || prior.workEnabled !== body.workEnabled) || typeof body.version !== 'string' || !/^[a-f0-9]{64}$/.test(body.version) || !Number.isSafeInteger(body.expires) || !note(body.label) || !note(body.effect) || typeof body.workEnabled !== 'boolean') throw Error('Invalid finished action receipt; no retry was made.');
  const handoff = finishedActionHandoff(request, body.version, body.expires, ctx.home);
  if (request.preview ? Object.hasOwn(body, 'handoff') : body.handoff !== handoff) throw Error('Invalid exact Work handoff; no retry was made.');
  return { ok: true, home: body.home, action: body.action, project: body.project, item: body.item, head: body.head, generation: body.generation, version: body.version, expires: body.expires, preview: body.preview, status: body.status, label: body.label, effect: body.effect, workEnabled: body.workEnabled, ...(request.preview ? {} : { handoff }) };
}
export async function finishedActionAccess(args, ctx) {
  const { request, previewOnly } = parseFinishedAction(args);
  const observed = receipt(await ctx.request('/work/finished/action', request), request, ctx);
  if (previewOnly) return observed;
  const apply = { ...request, preview: false, generation: observed.generation };
  return receipt(await ctx.request('/work/finished/action', apply), apply, ctx, observed);
}
