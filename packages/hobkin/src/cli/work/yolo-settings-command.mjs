import { hostContext } from './named-commands.mjs';
import { isYoloSettingsRequest } from './yolo-settings.mjs';

export const YOLO_SETTINGS_HELP = `  yolo propose on|off [--project SLUG] [--confirm VERSION]
  yolo settings show [--project SLUG]
  yolo settings propose KEY VALUE [--project SLUG] [--confirm VERSION]
  yolo settings inherit KEY --project SLUG [--confirm VERSION]
    A proposal first reads the effective diff. Repeat the exact command with its one-use version to ask the native user; no worker, merge or deploy is requested now.
    Settings use the keys from show. Values: on/off, numbers, unlimited, none/mine/waiting/both, JSON arrays for kinds and askPaths.
    keptCurrent, tries and reviewPulls are global only. Inherit removes an override, rather than copying today's global value.
`;
export const wantsYoloSettings = args => args[0] === 'yolo' && ['propose','settings'].includes(args[1]);
const invalid = () => { throw Error('Invalid YOLO settings command. Run hobkin work help.'); };
function valueOf(text) {
  if (text === 'on') return true;
  if (text === 'off') return false;
  if (text === 'unlimited') return null;
  if (['none','mine','waiting','both'].includes(text)) return text;
  try { return JSON.parse(text); } catch { return invalid(); }
}
export function parseYoloSettings(args) {
  if (!wantsYoloSettings(args)) return null;
  const words = args.slice(2);
  let request;
  if (args[1] === 'propose') {
    const value = words.shift();
    if (!['on','off'].includes(value)) invalid();
    request = {action:'switch',project:null,on:value === 'on'};
  } else {
    const action = words.shift();
    if (!['show','propose','inherit'].includes(action)) invalid();
    request = {action,project:null};
    if (action !== 'show') request.key = words.shift();
    if (action === 'propose') request.value = valueOf(words.shift());
  }
  const flags = new Set();
  while (words.length) {
    const flag = words.shift();
    if (flags.has(flag)) invalid();
    flags.add(flag);
    switch (flag) {
      case '--project': request.project = words.shift(); break;
      case '--confirm': request.confirm = words.shift(); break;
      case '--preview': case '--json': break;
      default: invalid();
    }
  }
  if (flags.has('--preview') && flags.has('--confirm') || request.action === 'show' && (flags.has('--confirm') || flags.has('--preview')) || !isYoloSettingsRequest(request)) invalid();
  return request;
}

function receiptMatches(r, req, home) {
  if (!r || r.ok !== true || r.home !== home || typeof r.epoch !== 'string' || !r.epoch || r.action !== req.action || r.project !== req.project) return false;
  if (r.status === 'unsupported') return Object.hasOwn(r,'legacy');
  const scopeMatches = s => s && (req.project === null ? s.project === null : s.project?.slug === req.project);
  if (req.action === 'show') return r.status === 'read' && scopeMatches(r.shown?.current) && Array.isArray(r.shown.peers);
  if (r.field !== (req.action === 'switch' ? 'switch' : req.key) || typeof r.effect !== 'string' || !Array.isArray(r.diff) || !r.diff.length || !scopeMatches(r.diff[0]) || r.diff.some(d=>!d.before || !d.after)) return false;
  if (req.confirm) return r.status === 'applied' && r.version === req.confirm && scopeMatches(r.shown?.current);
  if (r.status === 'handoff') return typeof r.handoff === 'string' && typeof r.reason === 'string';
  return r.status === 'preview' && typeof r.version === 'string' && /^[a-f0-9-]{36}$/.test(r.version);
}
export async function runYoloSettings(args,{root,output,context=hostContext}) {
  const request = parseYoloSettings(args);
  if (!request) invalid();
  const ctx = await context(root);
  const receipt = await ctx.request('/work/yolo-settings', request);
  if (!receiptMatches(receipt,request,ctx.home)) throw Error('YOLO settings receipt unconfirmed. Inspect current settings; no retry was made.');
  output.write(`${JSON.stringify(receipt,null,2)}\n`);
  return receipt.status === 'unsupported' || receipt.status === 'handoff' ? 1 : 0;
}
