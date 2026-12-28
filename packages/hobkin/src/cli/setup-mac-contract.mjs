// Setup Mac is a mounted review. It has no authority to install or run a launcher.
const shape = (v, fields) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === fields.length && fields.every(k=>Object.hasOwn(v,k));
const ids = ['bun','node','pi','sign-in','git','gh','tla','agentic-search','claude','antigravity','hex','qmd','package:pi-extended-teams','package:pi-agentic-search','package:pi-solid-tasks','package:pi-autoresearch','package:pi-search-hub'];
const piControls = ['install','retry','look-again','copy-command','prompt'];
const fixes = ['install','install-package','sign-in','command','install-program','sign-in-program'];
const base = ['kind','op'];
export const SETUP_MAC_HELP = 'setup needs [recheck | remedy ID] [--json]  read recorded Check this Mac rows, explicitly measure again, or focus a human-only remedy\n  open setup --check-mac [--json]  focus the mounted review\n  setup pi install|retry|look-again|copy-command|prompt [--json]  focus the exact available Pi panel control (requires your click)\n  setup launcher [--json]  focus the offered launcher field (requires your input and submit)';
export function isSetupMacAction(a) {
  if(a?.kind!=='setup-mac-window')return false;
  if(['inspect','focus','recheck','launcher'].includes(a.op))return shape(a,base);
  if(a.op==='remedy')return shape(a,[...base,'id'])&&ids.includes(a.id);
  return a.op==='pi'&&shape(a,[...base,'control'])&&piControls.includes(a.control);
}
export function parseSetupMacArgs(args) {
  if(!['--check-mac','needs','launcher','pi'].includes(args[0]))return undefined;
  const words=[...args],json=words.at(-1)==='--json';if(json)words.pop();
  const first=words.shift();let action;
  if(first==='--check-mac')action={kind:'setup-mac-window',op:'focus'};
  if(first==='launcher')action={kind:'setup-mac-window',op:'launcher'};
  if(first==='pi')action={kind:'setup-mac-window',op:'pi',control:words.shift()};
  if(first==='needs'){
    const op=words.shift()??'inspect';
    action={kind:'setup-mac-window',op};
    if(op==='remedy')action.id=words.shift();
    if(!['inspect','recheck','remedy'].includes(op)||args[1]==='inspect')throw Error(SETUP_MAC_HELP);
  }
  if(words.length||!isSetupMacAction(action))throw Error(SETUP_MAC_HELP);
  return {action,json};
}
function row(r) {
  if (!shape(r, ['id','group','found','fix']) || !ids.includes(r.id) || typeof r.found !== 'boolean') return false;
  // A background download is not ready yet, but it has no action until it fails.
  if (r.id === 'hex') return r.group === 'optional' && (r.fix === null || (!r.found && r.fix === 'install'));
  return ['run','code','features','optional'].includes(r.group) && (r.found ? r.fix === null : fixes.includes(r.fix));
}
function isReceipt(r){
  if(!isSetupMacAction(r?.action))return false;
  const {op}=r.action;
  if(op==='inspect'||op==='recheck')return shape(r,['action','effect','rows'])&&r.effect===(op==='inspect'?'recorded':'measured')&&Array.isArray(r.rows)&&r.rows.length>0&&r.rows.length<=ids.length&&r.rows.every(row)&&new Set(r.rows.map(v=>v.id)).size===r.rows.length;
  if(!shape(r,['action','effect','control']))return false;
  if(op==='focus')return r.effect==='focused'&&r.control==='look-again';
  if(r.effect!=='awaiting-human')return false;
  if(op==='launcher')return r.control==='launcher';
  if(op==='pi')return r.control===r.action.control;
  return op==='remedy'&&['install','connect','sign-in','copy','look-again'].includes(r.control);
}
export function isSetupMacView(v){
  return shape(v,['screen','revision','visible','focus','overlay','selection','overlayStack','setupMac'])&&v.screen==='setup'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&v.visible===true&&v.focus===null&&v.overlay==='setup'&&v.selection===null&&Array.isArray(v.overlayStack)&&v.overlayStack.length===1&&v.overlayStack[0]==='setup'&&isReceipt(v.setupMac);
}
export function matchesSetupMacView(action,v){
  return isSetupMacAction(action)&&isSetupMacView(v)&&Object.keys(action).length===Object.keys(v.setupMac.action).length&&Object.keys(action).every(k=>action[k]===v.setupMac.action[k]);
}
