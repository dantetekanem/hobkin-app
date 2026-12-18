const exact = (v, keys) => v !== null && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
const id = v => typeof v === 'string' && /^[a-z0-9][a-z0-9._-]{0,63}$/.test(v);
const routes = ['sign-in','api-key','cloud'];
export const setupSigninControls=Object.freeze(['cancel','reopen-link','prompt-finish','keychain-reference','keychain-confirm','keychain-not-now','first-model-go-on']);
const offer=v=>typeof v==='string'&&/^[a-f0-9]{32}$/.test(v);
const control=v=>setupSigninControls.includes(v);
export const SETUP_SIGNIN_HELP = 'providers list [--json] | providers status PROVIDER [--json] | providers connect PROVIDER sign-in|api-key|cloud [--json] | providers controls [--json] | providers focus CONTROL OFFER [--json] (only focus a native control; human does authentication). List/status report the last host observation, not an auth probe.';
export function isSetupSigninAction(v) {
  if (v?.kind !== 'setup-signin-window') return false;
  if (v.op === 'controls') return exact(v,['kind','op']);
  if (v.op === 'focus') return exact(v,['kind','op','control','offer']) && control(v.control) && offer(v.offer);
  if (v.op === 'list') return exact(v,['kind','op']);
  if (v.op === 'status') return exact(v,['kind','op','provider']) && id(v.provider);
  return v.op === 'connect' && exact(v,['kind','op','provider','route']) && id(v.provider) && routes.includes(v.route);
}
export function parseSetupSigninArgs(args) {
  if (!['list','status','connect','controls','focus'].includes(args[0])) return;
  const words=[...args], json=words.at(-1)==='--json'; if(json) words.pop();
  const [op,provider,route]=words;
  const action=op==='focus'?{kind:'setup-signin-window',op,control:provider,offer:route}:{kind:'setup-signin-window',op,...(words.length>=2?{provider}:{}),...(words.length>=3?{route}:{})};
  if(words.length>3 || !isSetupSigninAction(action)) throw Error(`Usage: hobkin ${SETUP_SIGNIN_HELP}`);
  return {action,json};
}
export function providerObservation(state) {
  if (!state) return null;
  const modelProviders = new Set(state.models.map(m => m.provider));
  return state.providers.filter(p=>id(p.id)&&typeof p.connected==='boolean').map(p=>({id:p.id,connected:p.connected,routes:[...(p.signIn?['sign-in']:[]),...(p.apiKey?['api-key']:[]),...(p.cloud?['cloud']:[])],modelAvailable:p.connected&&modelProviders.has(p.id)}));
}
const provider = v => exact(v,['id','connected','routes','modelAvailable']) && id(v.id) && typeof v.connected==='boolean' && typeof v.modelAvailable==='boolean' && (!v.modelAvailable||v.connected) && Array.isArray(v.routes) && v.routes.every(r=>routes.includes(r)) && new Set(v.routes).size===v.routes.length;
const receipt = v => v?.op==='controls' ? exact(v,['op','offer','controls'])&&offer(v.offer)&&Array.isArray(v.controls)&&v.controls.every(control)&&new Set(v.controls).size===v.controls.length : v?.op==='focus' ? exact(v,['op','control','offer','outcome'])&&control(v.control)&&offer(v.offer)&&v.outcome==='awaiting-human' : v?.op==='connect' ? exact(v,['op','provider','route','outcome'])&&id(v.provider)&&routes.includes(v.route)&&v.outcome==='awaiting-human' : (v?.op==='list'||v?.op==='status') && exact(v,['op','providers','source',...(v.op==='status'?['provider']:[])]) && v.source==='host-observed' && Array.isArray(v.providers) && v.providers.length<=512 && v.providers.every(provider) && new Set(v.providers.map(p=>p.id)).size===v.providers.length && (v.op==='list'||id(v.provider)&&v.providers.length===1&&v.providers[0].id===v.provider);
export function isSetupSigninView(v) {
  return exact(v,['screen','revision','visible','focus','overlay','selection','overlayStack','setupSignin']) && v.screen==='connect' && Number.isSafeInteger(v.revision)&&v.revision>=0&&v.visible===true&&v.focus===null&&v.selection===null&&Array.isArray(v.overlayStack)&&receipt(v.setupSignin)&&((v.overlay===null&&v.overlayStack.length===0)||(['connect','controls','focus'].includes(v.setupSignin.op)&&v.overlay==='setup'&&v.overlayStack.length===1&&v.overlayStack[0]==='setup'));
}
export function matchesSetupSigninView(action,v) {
  return isSetupSigninAction(action)&&isSetupSigninView(v)&&action.op===v.setupSignin.op&&(action.op!=='focus'||action.control===v.setupSignin.control&&action.offer===v.setupSignin.offer)&&(action.op==='list'||action.op==='controls'||action.op==='focus'||action.provider===v.setupSignin.provider)&&(action.op!=='connect'||action.route===v.setupSignin.route);
}
