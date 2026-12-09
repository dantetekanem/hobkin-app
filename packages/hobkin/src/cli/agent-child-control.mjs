const id = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,255}$/;
const owner = /^durable:[a-f0-9]{8}$/;
export function parseChildControl(words) {
  const [action, handle, child, flag, lifecycle, ...rest] = words;
  const invalid = () => { throw Error('Use agents child message|interrupt|stop durable:ID CHILD --lifecycle ID [TEXT] [--json].'); };
  if (!['message','interrupt','stop'].includes(action) || !owner.test(handle ?? '') || !id.test(child ?? '') || !child.startsWith('teams:') || flag !== '--lifecycle' || !id.test(lifecycle ?? '')) invalid();
  let text;
  if (action === 'message') { text = rest.shift(); if (typeof text !== 'string' || !text.trim() || text.length > 8000 || /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text)) invalid(); }
  if (rest.length > 1 || rest.length === 1 && rest[0] !== '--json') invalid();
  return { body: { owner: handle, child, lifecycle, action, ...(text === undefined ? {} : { text }) }, json: rest.length === 1 };
}
export async function childControl(ctx, words) {
  const { body: intent, json } = parseChildControl(words);
  const { ok, body } = await ctx.request('/agents/child', intent, '', 180000);
  if (!ok && body?.ok === false && ['invalid','forbidden','unauthorized','unavailable','unsupported','stale','busy','declined','indeterminate'].includes(body.code)) throw Error(`Child action: ${body.code}.`);
  if (!ok || body?.ok !== true || body.home !== ctx.home || body.owner !== intent.owner || body.child !== intent.child || body.lifecycle !== intent.lifecycle || body.action !== intent.action || body.status !== 'requested' || JSON.stringify(body).includes(ctx.token)) throw Error('Invalid child action receipt from Hobkin host.');
  return `${JSON.stringify({status:body.status,owner:body.owner,child:body.child,lifecycle:body.lifecycle,action:body.action},null,json?0:2)}\n`;
}
