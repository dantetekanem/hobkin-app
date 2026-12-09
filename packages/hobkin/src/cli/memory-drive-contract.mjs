const kinds=['user','preference','date','decision','project','pointer'];
const filters=['all',...kinds,'now','past','unkept'];
const operations=['keep','edit','privacy','undo'];
const menuControls=['make-private','copy-name','forget'];
const editorControls=['until','clear','save','cancel'];
const name=v=>typeof v==='string'&&/^[a-z0-9][a-z0-9-]{1,59}$/.test(v);
const token=v=>typeof v==='string'&&/^[0-9a-f]{32}$/.test(v);
const exact=(v,keys)=>v!==null&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===keys.length&&keys.every(k=>Object.hasOwn(v,k));
export const MEMORY_DRIVE_HELP=`  open memory [--name NAME | --kind KIND | --filter all|now|past|unkept | --search WORDS]  navigate the native Memory page; no memory text is returned
  memory keep|edit|privacy|undo RECEIPT  focus an exact offered native control (privacy: More menu); the user acts there. Copy control receipt from a row for an offered unkept memory, not its contents. Private memories stay native-only.
  memory control new  focus Add a memory on the current Memory page; open the editor yourself.
  memory control make-private|copy-name|forget RECEIPT  focus the exact item in that row's already-open More menu; open More yourself first.
  memory control until|clear|save|cancel RECEIPT|new  focus the exact control in the already-open public editor (Clear only when present). Nothing is activated.
  Share and private-only rows/editors are native-only: accepting their names or issuing selection receipts would reveal private existence.
  Undo targets the specific save/forget, not Restore. Existing memory get/list/search and durable write rules are unchanged.\n`;
export function isMemoryDriveAction(a){
  if(a?.kind!=='memory-drive')return false;
  if(operations.includes(a.op))return exact(a,['kind','op','receipt'])&&token(a.receipt);
  if(a.op==='control')return a.control==='new'&&exact(a,['kind','op','control']) || exact(a,['kind','op','control','target'])&&(menuControls.includes(a.control)&&token(a.target)||editorControls.includes(a.control)&&(a.target==='new'||token(a.target)));
  if(a.op!=='open')return false;
  return exact(a,['kind','op']) || exact(a,['kind','op','name'])&&name(a.name) || exact(a,['kind','op','filter'])&&filters.includes(a.filter) || exact(a,['kind','op','query'])&&typeof a.query==='string'&&a.query.length>0&&a.query.length<=200&&!/[\p{Cc}\p{Cf}]/u.test(a.query);
}
export function parseMemoryDrive(command,args){
  const words=[...args];let json=false;
  if(words.at(-1)==='--json'){words.pop();json=true;}
  const invalid=()=>{throw Error('Invalid native memory operation. See hobkin open --help.');};
  let action;
  if(command==='open'&&words[0]==='memory'){
    words.shift();
    if(words.length===1&&['help','-h','--help'].includes(words[0]))return {help:true};
    action={kind:'memory-drive',op:'open'};
    if(words.length===2){const [flag,value]=words;
      if(flag==='--name')action.name=value;
      else if(flag==='--kind'&&kinds.includes(value)||flag==='--filter')action.filter=value;
      else if(flag==='--search')action.query=value;
      else invalid();
    }else if(words.length)invalid();
  }else if(command==='memory'&&words[0]==='control'){
    if(words.length!==2&&words.length!==3)invalid();
    action={kind:'memory-drive',op:'control',control:words[1],...(words.length===3?{target:words[2]}:{})};
  }else if(command==='memory'&&operations.includes(words[0])){
    if(words.length!==2)invalid();
    action={kind:'memory-drive',op:words[0],receipt:words[1]};
  }else return undefined;
  if(!isMemoryDriveAction(action))invalid();
  return {action,json};
}
function matchesReceipt(a,r){
  if(!isMemoryDriveAction(a)||r?.op!==a.op||r.private!==false)return false;
  if(a.op==='open'){
    const fields=['op','status','private'];
    if(a.name)fields.push('receipt');
    if(a.filter)fields.push('filter');
    if(a.query)fields.push('search');
    return r.status==='revealed'&&exact(r,fields)&&(!a.name||token(r.receipt))&&(!a.filter||r.filter===a.filter)&&(!a.query||r.search===true);
  }
  if(a.op==='control')return exact(r,['op','status','private','control',...(a.target?['target']:[])])&&r.status==='human-handoff'&&r.control===a.control&&r.target===a.target;
  return exact(r,['op','status','private','receipt'])&&r.status==='human-handoff'&&r.receipt===a.receipt;
}
function closedView(v){
  const menu=v?.memoryDrive?.op==='control'&&menuControls.includes(v.memoryDrive.control);
  return exact(v,['screen','revision','visible','focus','overlay','overlayStack','selection','memoryDrive'])&&v.screen==='memory'&&Number.isSafeInteger(v.revision)&&v.revision>=0&&v.visible===true&&v.focus===(menu?'overlay':null)&&v.overlay===(menu?'menu':null)&&v.selection===null&&Array.isArray(v.overlayStack)&&(menu?v.overlayStack.length===1&&v.overlayStack[0]==='menu':v.overlayStack.length===0);
}
export function matchesMemoryDrive(a,v){return closedView(v)&&matchesReceipt(a,v.memoryDrive);}
export function isMemoryDriveView(v){
  if(!closedView(v))return false;
  const r=v.memoryDrive;
  if(r?.op==='control')return matchesReceipt({kind:'memory-drive',op:'control',control:r.control,...(r.target?{target:r.target}:{})},r);
  return r?.op==='open'?matchesReceipt({kind:'memory-drive',op:'open',...(r.receipt?{name:'selected'}:{}),...(r.filter?{filter:r.filter}:{}),...(r.search?{query:'search'}:{})},r):matchesReceipt({kind:'memory-drive',op:r?.op,receipt:r?.receipt},r);
}
