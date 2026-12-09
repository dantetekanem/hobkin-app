// Closed, named workspace operations. Local navigation and reviewer's memory only.
const operations = {
  view: { read: [], mode: [['value', ['story', 'roam']]], look: [['value', ['graph', 'code']]], step: [['target']], number: [['number','number']], next: [], previous: [], first: [], last: [], back: [], forward: [], 'back-to-step': [] },
  graph: { read: [], whole: [], fit: [], outline: [], flow: [['value', ['left-to-right', 'top-to-bottom']]], 'reset-layout': [], pan: [['x','number'],['y','number']], zoom: [['percent','number']], 'move-node': [['target'], ['x', 'number'], ['y', 'number']], 'toggle-zone': [['target']], 'next-zone': [], 'previous-zone': [], 'toggle-group': [['target']] },
  focus: { node: [['target']], neighbor: [['value', ['up', 'down', 'left', 'right']]], find: [['target']], 'next-unseen': [], 'previous-unseen': [] },
  outline: { open: [], read: [], filter: [['value','query']], select: [['target']], close: [] },
  finder: { open: [], read: [], filter: [['value','query']], highlight: [['target']], select: [['target']], 'select-id': [['target']], close: [] },
  shortcuts: { open: [], read: [], close: [] },
  seen: { toggle: [['target']], mark: [['target']], unmark: [['target']], 'toggle-file': [['target']] },
  wire: { open: [['target']], close: [], confirm: [['target']], remove: [['target']], restore: [['target']], next: [] },
};
export function reviewWorkspaceHelp(family) {
  const identity = '--id ID --head SHA --layer ITEM [--json]';
  if (family === undefined) return `  reviews ${Object.keys(operations).join('|')} OP [VALUE ...] ${identity}\n    Use reviews FAMILY --help for its actions. Only the mounted review is changed.\n`;
  if (!Object.hasOwn(operations, family)) return null;
  const forms = Object.entries(operations[family]).map(([op, params]) => [op, ...params.map(([key, choices]) => Array.isArray(choices) ? choices.join('|') : key.toUpperCase())].join(' '));
  return `reviews ${family} OP [VALUE ...] ${identity}\n${forms.map(form => '  ' + form).join('\n')}\n${family==='finder'?"  filter '' clears the query. Read returns displayed hit IDs and active hit; highlight/select-id accept those exact IDs.\n  Filter and highlight report requests; read to observe the mounted list. Select retains its unique exact-match behavior.\n":''}`;
}
const base = ['kind', 'family', 'op', 'id', 'head', 'layer'];
const object = v => v !== null && typeof v === 'object' && !Array.isArray(v);
const text = v => typeof v === 'string' && v.length > 0 && v.length <= 512 && !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const query=v=>typeof v==='string'&&v.length<=512&&!/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(v);
const canonicalId=id=>typeof id==='string' && /^(?:change:[a-z0-9][a-z0-9-]{0,63}:[A-Za-z0-9][A-Za-z0-9._-]{0,63}|pr:(?:(?!github:)[a-z][a-z0-9-]{0,31}:)?[a-z0-9][a-z0-9._-]{0,99}\/[a-z0-9][a-z0-9._-]{0,99}\/[1-9][0-9]{0,8})$/.test(id) && (!id.startsWith('pr:') || !id.includes('..'));
const point=v=>shape(v,['x','y'])&&Number.isFinite(v.x)&&Number.isFinite(v.y);
const viewport=v=>shape(v,['x','y','zoom'])&&[v.x,v.y,v.zoom].every(Number.isFinite)&&v.zoom>0;
const sha=v=>typeof v==='string'&&/^[a-f0-9]{40}$/.test(v);
const fields = a => Object.hasOwn(operations, a?.family) && Object.hasOwn(operations[a.family], a?.op) ? operations[a.family][a.op] : null;
const shape = (v, keys) => object(v) && Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v,k));
export function isReviewWorkspaceAction(a) {
  const names = fields(a);
  return names !== null && shape(a, [...base,...names.map(([name])=>name)]) && a.kind === 'review-workspace' && canonicalId(a.id) && sha(a.head) && text(a.layer) && (!a.id.startsWith('change:') || a.id.split(':')[2]===a.layer) && (a.op!=='number'||a.number>=1) && (a.op!=='zoom'||a.percent>=8&&a.percent<=160) && names.every(([name, type]) => Array.isArray(type) ? type.includes(a[name]) : type === 'number' ? Number.isSafeInteger(a[name]) && Math.abs(a[name]) <= 1_000_000 : type === 'query' ? query(a[name]) : text(a[name]));
}
export function parseReviewWorkspaceArgs(command,args) {
  if (!Object.hasOwn(operations,command)) return undefined;
  const fail=()=>{throw Error(`Use reviews ${command} OP [VALUE ...] --id ID --head HEAD --layer ITEM [--json].`);};
  const words=[...args]; const json=words.at(-1)==='--json'; if(json)words.pop();
  const action={kind:'review-workspace',family:command,op:words.shift()};
  const names=fields(action); if(names===null)fail();
  for(const [name,type] of names){ const value=words.shift(); if(value===undefined||value.startsWith('--'))fail(); action[name]=type==='number'&&/^-?\d+$/.test(value)?Number(value):value; }
  while(words.length){const flag=words.shift(); const key=flag?.slice(2); if(!['--id','--head','--layer'].includes(flag)||Object.hasOwn(action,key))fail(); const value=words.shift(); if(value===undefined||value.startsWith('--'))fail(); action[key]=value;}
  if(!isReviewWorkspaceAction(action)||new TextEncoder().encode(JSON.stringify(action)).byteLength>4096)fail();
  return {action,json};
}
const outlineAction=a=>a?.family==='outline'||a?.family==='graph'&&a?.op==='outline';
const outlineState=v=>shape(v,['status'])&&v.status==='requested'||shape(v,['status','open','query','rows','focused'])&&v.status==='observed'&&typeof v.open==='boolean'&&Array.isArray(v.rows)&&v.rows.every(text)&&typeof v.focused==='boolean'&&(v.open?query(v.query):v.query===null&&v.rows.length===0&&!v.focused);
const finderAction=a=>a?.family==='finder'&&['read','filter','highlight','select-id'].includes(a.op);
const finderState=v=>shape(v,['status'])&&v.status==='requested'||shape(v,['status','query','active','rows'])&&v.status==='observed'&&query(v.query)&&Array.isArray(v.rows)&&v.rows.length<=8&&v.rows.every(row=>shape(row,['id','title','subtitle'])&&text(row.id)&&typeof row.title==='string'&&row.title.length<=512&&(row.subtitle===null||typeof row.subtitle==='string'&&row.subtitle.length<=512))&&new Set(v.rows.map(row=>row.id)).size===v.rows.length&&(v.rows.length?v.rows.some(row=>row.id===v.active):v.active===null);
export function isReviewWorkspaceView(v) {
  const r=v?.reviewWorkspace;
  const panel=['finder','shortcuts'].includes(r?.action?.family)&&(['open','read'].includes(r?.action?.op)||r?.action?.family==='finder'&&['filter','highlight'].includes(r.action.op));
  return shape(v,['screen','revision','visible','focus','overlay','selection','overlayStack','reviewWorkspace']) && v.screen==='review' && Number.isSafeInteger(v.revision) && v.revision>=0 && v.visible===true && v.focus===null && Array.isArray(v.overlayStack) && (panel ? v.overlay==='dialog' && v.overlayStack.length===1 && v.overlayStack[0]===r.action.family : v.overlay===null && v.overlayStack.length===0) && v.selection===r?.action?.id && shape(r,['action','state']) && isReviewWorkspaceAction(r.action) && shape(r.state,['mode','look','step','stepNumber','focus','whole','finder','outlineAsked','wire','flow','seen','remainingUnseen','removed','confirmed','viewport','stepIds','pointed','moveKey','initialMoveKey','initialOutlineAsked','focusedGraph','foldedZones','openedGroups','affected','initialViewport','markedAll','position','available','panel',...(outlineAction(r.action)?['outline']:[]),...(finderAction(r.action)?['finderDetails']:[]),...(r.action.family==='shortcuts'?['shortcutFocus']:[])]) && (r.action.family!=='shortcuts'||r.state.shortcutFocus===(panel?'sheet':'restored')) && (outlineAction(r.action)?outlineState(r.state.outline):true) && (finderAction(r.action)?finderState(r.state.finderDetails):true) && (panel?typeof r.state.panel==='string'&&r.state.panel.length>0&&r.state.panel.length<=12000:r.state.panel===null) && (r.state.remainingUnseen===null || Number.isSafeInteger(r.state.remainingUnseen) && r.state.remainingUnseen>=0) && ['story','roam'].includes(r.state.mode) && ['graph','code'].includes(r.state.look) && (r.state.step===null ? r.state.stepNumber===null : text(r.state.step)&&Number.isSafeInteger(r.state.stepNumber)&&r.state.stepNumber>=1) && (r.state.wire===null||text(r.state.wire)) && ['left-to-right','top-to-bottom'].includes(r.state.flow) && typeof r.state.whole==='boolean' && typeof r.state.finder==='boolean' && Number.isSafeInteger(r.state.outlineAsked) && r.state.outlineAsked>=0 && Number.isSafeInteger(r.state.moveKey) && r.state.moveKey>=0 && Number.isSafeInteger(r.state.initialMoveKey) && r.state.initialMoveKey>=0 && Number.isSafeInteger(r.state.initialOutlineAsked) && r.state.initialOutlineAsked>=0 && typeof r.state.focusedGraph==='boolean' && (r.state.pointed===null||text(r.state.pointed)) && (r.state.viewport===null||viewport(r.state.viewport)) && (r.state.initialViewport===null||viewport(r.state.initialViewport)) && typeof r.state.markedAll==='boolean' && (r.state.position===null||point(r.state.position)) && (r.state.available===null||shape(r.state.available,['nodes','steps','wires','zones','groups','files'])&&Object.values(r.state.available).every(ids=>Array.isArray(ids)&&ids.every(text))) && ['focus','seen','removed','confirmed','stepIds','foldedZones','openedGroups','affected'].every(k=>Array.isArray(r.state[k])&&r.state[k].every(text));
}
export function matchesReviewWorkspace(action,v) {
  if(!isReviewWorkspaceAction(action)||!isReviewWorkspaceView(v)||!Object.keys(action).every(k=>action[k]===v.reviewWorkspace.action[k])) return false;
  const s=v.reviewWorkspace.state;
  switch(action.family+':'+action.op){
    case 'finder:open': return s.finder && s.panel!==null;
    case 'finder:read': return s.finder && s.panel!==null && s.finderDetails?.status==='observed';
    case 'finder:filter': case 'finder:highlight': return s.finder && s.panel!==null && s.finderDetails?.status==='requested';
    case 'finder:select-id': return !s.finder && s.panel===null && s.finderDetails?.status==='requested' && s.affected.length===1&&s.pointed===s.affected[0];
    case 'shortcuts:open': case 'shortcuts:read': return s.panel!==null&&s.shortcutFocus==='sheet';
    case 'finder:select': return !s.finder && s.panel===null && s.affected.length===1&&s.pointed===s.affected[0];
    case 'finder:close': return !s.finder && s.panel===null;
    case 'shortcuts:close': return s.panel===null&&s.shortcutFocus==='restored';
    case 'view:mode': return s.mode===action.value;
    case 'view:look': return s.look===action.value;
    case 'graph:whole': return s.whole;
    case 'graph:fit': return s.moveKey>s.initialMoveKey;
    case 'graph:outline': return s.outline?.status==='requested' && s.outlineAsked>s.initialOutlineAsked;
    case 'outline:open': case 'outline:close': return s.outline?.status==='requested';
    case 'outline:read': return s.outline?.status==='observed';
    case 'outline:filter': return s.outline?.status==='requested';
    case 'outline:select': return s.outline?.status==='requested'&&s.affected.length===1&&s.pointed===s.affected[0];
    case 'view:step': return s.stepIds.includes(action.target);
    case 'view:number': return s.mode==='story' && s.stepNumber===action.number;
    case 'graph:pan': return s.viewport!==null&&s.initialViewport!==null&&Math.abs(s.viewport.x-s.initialViewport.x-action.x)<.001&&Math.abs(s.viewport.y-s.initialViewport.y-action.y)<.001;
    case 'graph:move-node': return s.position?.x===action.x&&s.position?.y===action.y;
    case 'view:read': case 'graph:read': return s.available!==null;
    case 'focus:node': case 'focus:find': case 'focus:neighbor': return s.affected.length===1&&s.pointed===s.affected[0];
    case 'seen:toggle': case 'seen:toggle-file': return s.affected.length>0&&s.affected.every(id=>s.seen.includes(id)===s.markedAll);
    case 'graph:zoom': return s.viewport!==null && Math.abs(s.viewport.zoom-action.percent/100)<0.0001;
    case 'seen:mark': return s.affected.length>0&&s.affected.every(id=>s.seen.includes(id));
    case 'seen:unmark': return s.affected.length>0&&s.affected.every(id=>!s.seen.includes(id));
    case 'graph:flow': return s.flow===action.value;
    case 'wire:open': return s.wire===action.target;
    case 'wire:close': return s.wire===null;
    case 'wire:confirm': return s.confirmed.includes(action.target);
    case 'wire:remove': return s.removed.includes(action.target);
    case 'wire:restore': return !s.removed.includes(action.target)&&!s.confirmed.includes(action.target);
    default: return true;
  }
}
