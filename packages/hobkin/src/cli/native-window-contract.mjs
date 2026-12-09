const operations = ['status','show','hide','focus','fullscreen','minimize','maximize','reload','retry','menu'];
export const menus = Object.freeze({
  'file-close':'File > Close: hides the window; the child host keeps working.',
  'window-close':'Window > Close: hides the window; the child host keeps working.',
  'quit':'hobkin > Quit: exits the app and stops its child host; work may be interrupted.',
  'about':'hobkin > About hobkin', 'services':'hobkin > Services', 'hide-app':'hobkin > Hide hobkin', 'hide-others':'hobkin > Hide Others',
  'undo':'Edit > Undo','redo':'Edit > Redo','cut':'Edit > Cut','copy':'Edit > Copy','paste':'Edit > Paste','select-all':'Edit > Select All',
  'move':'Drag the Hobkin title bar to move the window.', 'resize':'Drag the Hobkin window edge to resize it.',
  'permissions':'Use macOS System Settings > Privacy & Security to review privacy permissions; nothing was changed.',
  'notifications':'Use macOS System Settings > Notifications > Hobkin; nothing was changed.',
  'microphone':'Use macOS System Settings > Privacy & Security > Microphone; nothing was changed.',
  'accessibility':'Use macOS System Settings > Privacy & Security > Accessibility; nothing was changed.',
  'reopen':'Use the Hobkin Dock icon to restore the hidden window.',
});
export const RELOAD_ROUTE='Use Reload in the displayed Hobkin window error panel. Reload disconnects this window; inspect status again after it reconnects.';
export const WINDOW_HELP='  window status|show|hide|focus|fullscreen [on|off]|minimize|maximize|reload|retry [--json]\n    reload requests a clean window reload; never certifies recovery. Protected/error state may require the existing error panel or refuse.\n  window menu TARGET [--json]  native handoff: '+Object.keys(menus).join('|')+'\n';
const record=v=>v!==null&&typeof v==='object'&&!Array.isArray(v);
const keys=(v,...fields)=>record(v)&&Object.keys(v).length===fields.length&&fields.every(f=>Object.hasOwn(v,f));
export function isNativeWindowAction(v){
 return record(v)&&v.kind==='native-window'&&operations.includes(v.op)&&(
  v.op==='menu'?keys(v,'kind','op','target')&&typeof v.target==='string'&&Object.hasOwn(menus,v.target):
  v.op==='fullscreen'?keys(v,'kind','op','enabled')&&typeof v.enabled==='boolean':keys(v,'kind','op'));
}
export function parseNativeWindow(args){
 if(args.length===1&&['--help','-h','help'].includes(args[0]))return{help:true};
 const words=[...args], json=words.at(-1)==='--json'; if(json)words.pop();
 const op=words.shift(), action={kind:'native-window',op};
 if(op==='fullscreen') {const value=words.shift()??'on';if(!['on','off'].includes(value))throw Error(WINDOW_HELP);action.enabled=value==='on';}
 if(op==='menu')action.target=words.shift();
 if(words.length||!isNativeWindowAction(action))throw Error(WINDOW_HELP);
 return{action,json};
}
export function isNativeState(v){return keys(v,'visible','focused','fullscreen','minimized','maximized')&&Object.values(v).every(x=>typeof x==='boolean');}
export function isNativeWindowView(v){
 if(!keys(v,'screen','revision','visible','focus','overlay','selection','nativeWindow')||v.screen!=='native-window'||!Number.isSafeInteger(v.revision)||v.revision<0||v.focus!==null||v.overlay!==null||v.selection!==null)return false;
 const r=v.nativeWindow;
 return keys(r,'op','state','recovery','effect','route')&&operations.includes(r.op)&&isNativeState(r.state)&&v.visible===r.state.visible&&['starting','unknown','ready','offline-paused','offline-retrying','window-error'].includes(r.recovery)&&['observed','applied','human-handoff','retry-requested','reload-requested'].includes(r.effect)&&(r.route===null||typeof r.route==='string'&&[...Object.values(menus),RELOAD_ROUTE].includes(r.route));
}
export function matchesNativeWindow(action,view){
 if(!isNativeWindowAction(action)||!isNativeWindowView(view))return false;
 const r=view.nativeWindow,s=r.state;if(r.op!==action.op)return false;
 if(action.op==='status')return r.effect==='observed'&&r.route===null;
 if(action.op==='menu')return r.effect==='human-handoff'&&r.route===menus[action.target];
 if(action.op==='reload')return s.visible&&!s.minimized&&(r.effect==='reload-requested'&&['ready','offline-paused','offline-retrying'].includes(r.recovery)&&r.route===null || r.effect==='human-handoff'&&r.recovery==='window-error'&&r.route===RELOAD_ROUTE);
 if(action.op==='retry')return r.effect==='retry-requested'&&s.visible&&!s.minimized&&r.route===null;
 return r.effect==='applied'&&r.route===null&&({show:()=>s.visible&&!s.minimized,hide:()=>!s.visible&&!s.focused,focus:()=>s.focused&&s.visible&&!s.minimized,fullscreen:()=>s.fullscreen===action.enabled,minimize:()=>s.minimized&&!s.focused,maximize:()=>s.maximized}[action.op]?.()===true);
}
