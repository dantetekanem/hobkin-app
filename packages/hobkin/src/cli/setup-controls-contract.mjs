const beats=['hello','sound','subscription','computer-late','launcher','pi','pi-ready','pi-later','found','connect','connected','name','name-hi','email','goals','goals-said','computer','computer-work','more','q1','q2','q3','q4','q5','q6','projects-said','routines-need','writing','written','first-run','first-run-started','thanks','usage','needs','settings','tour'];
const step=v=>typeof v==='string'&&(beats.includes(v)||/^cards-(?:code|project|business|life|job)$/.test(v));
const shape=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
const base=['kind','op'];
const question=v=>['projects-folder','projects','validation','project','business','job'].includes(v);
const followUp=v=>typeof v==='string'&&/^q[1-6]$/.test(v);
const value=v=>typeof v==='string'&&v.length<=600&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
export const SETUP_CONTROLS_HELP=`  open setup [--step STEP] [--json]  resume or reopen the story; named steps only inspect the current step\n  setup status [--json]  inspect story without exposing answers\n  setup next|back STEP --line N [--json], setup skip|finish STEP [--json]  exact current step; skip/finish await human\n  setup answer STEP VALUE [--json]  current name, email, sound, goals, computer, computer-late or more\n      sound: sound-on|sound-off; computer: personal|work; more: yes|no\n      goals: JSON array of offered names (Writing code, A project of my own, Starting a business, Keeping life in order, Finding a job) or own words\n  setup answer qN --question ID VALUE [--json]  exact current static follow-up; private answers omitted from receipts\n`;
export function isSetupControlsAction(a){
 if(a?.kind!=='setup-controls-window')return false;
 if(a.op==='status'||a.op==='open')return shape(a,base)||a.op==='open'&&shape(a,[...base,'step'])&&step(a.step);
 if(a.op==='answer')return value(a.value)&&(followUp(a.step)?shape(a,[...base,'step','question','value'])&&question(a.question)&&!['projects-folder','projects'].includes(a.question):shape(a,[...base,'step','value'])&&['name','email','sound','goals','computer','computer-late','more'].includes(a.step));
 if(['next','back'].includes(a.op))return shape(a,[...base,'step','line'])&&step(a.step)&&Number.isSafeInteger(a.line)&&a.line>=0&&a.line<=100&&!(a.op==='next'&&['writing','routines-need','tour','first-run','usage'].includes(a.step));
 return ['skip','finish'].includes(a.op)&&shape(a,[...base,'step'])&&step(a.step);
}
export function isSetupControlsView(v){
 if(!shape(v,['screen','revision','visible','focus','overlay','selection','overlayStack','setupControls'])||v.screen!=='setup'||!Number.isSafeInteger(v.revision)||v.revision<0||v.visible!==true||v.focus!==null||v.selection!==null||!Array.isArray(v.overlayStack)||!(shape(v.setupControls,['op','step','line','effect'])||shape(v.setupControls,['op','step','line','effect','question'])&&followUp(v.setupControls.step)&&question(v.setupControls.question)))return false;
 const r=v.setupControls;
 if(v.overlay===null)return v.overlayStack.length===0&&r.op==='status'&&r.step===null&&r.line===null&&r.effect==='closed';
 return v.overlay==='setup'&&v.overlayStack.length===1&&v.overlayStack[0]==='setup'&&['open','status','next','back','skip','finish','answer'].includes(r.op)&&step(r.step)&&Number.isSafeInteger(r.line)&&r.line>=0&&r.line<=100&&['inspected','navigated','saved','answered','awaiting-human','opening'].includes(r.effect);
}
export function matchesSetupControlsView(a,v){if(!isSetupControlsAction(a)||!isSetupControlsView(v)||v.setupControls.op!==a.op)return false;const r=v.setupControls;
 if(a.op==='open')return (!a.step||a.step===r.step)&&['inspected','opening'].includes(r.effect);
 if(a.op==='status')return ['closed','inspected','opening'].includes(r.effect);
 if(a.op==='next'||a.op==='back')return r.effect==='navigated'&&(r.step!==a.step||r.line!==a.line);
 if(a.op==='skip'||a.op==='finish')return r.step===a.step&&r.effect==='awaiting-human';
 return a.op==='answer'&&['saved','answered'].includes(r.effect)&&r.step!==a.step;
}
export function parseSetupControlsArgs(args,open=false){const words=[...args],json=words.at(-1)==='--json';if(json)words.pop();const first=words.shift();let action;
 if(open){if(first===undefined)action={kind:'setup-controls-window',op:'open'};else if(first==='--step'&&words.length===1&&step(words[0]))action={kind:'setup-controls-window',op:'open',step:words.shift()};else return undefined;}
 else {if(!['status','next','back','skip','finish','answer'].includes(first))return undefined;action={kind:'setup-controls-window',op:first};if(first!=='status')action.step=words.shift();if(first==='answer'){if(followUp(action.step)){if(words.shift()!=='--question')throw Error('Use the current setup question ID from setup status.');action.question=words.shift();}action.value=words.shift();}if(['next','back'].includes(first)){if(words.shift()!=='--line'||!/^\d+$/.test(words[0]??''))throw Error('Use the current setup step and line from setup status.');action.line=Number(words.shift());}}
 if(words.length||!isSetupControlsAction(action))throw Error('Invalid setup control. Run hobkin setup --help.');return {action,json};}
